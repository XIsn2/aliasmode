import type { ProfileAccessControl } from "./types.ts";

export interface StartupPresetSettings {
  startupMode: "last" | "urls";
  startupUrls: string[];
  openAccountPlatformPage: boolean;
  stayOnDetectionPage: boolean;
  skipDetectionPage: boolean;
}

export interface TranslateSettings {
  googleTranslatePrompt: boolean;
}

export type BrowserUiLocaleMode = "fixed" | "follow_fingerprint";

export interface BrowserUiLocaleSettings {
  mode: BrowserUiLocaleMode;
  locale: string;
}

export const SUPPORTED_BROWSER_UI_LOCALES = [
  "zh-CN",
  "zh-TW",
  "en-US",
  "en-GB",
  "ja",
  "ko",
  "de",
  "fr",
  "es",
  "ru",
  "pt-BR",
] as const;

export interface AccessControlPresetSettings {
  localAccessEnabled: boolean;
  localAccessUrls: string[];
  muteAudio: boolean;
  blockVideo: boolean;
  blockImagesOverKbEnabled: boolean;
  blockImagesOverKb: number;
}

export interface SimulatedPasteSettings {
  enabled: boolean;
  minDelayMs: number;
  maxDelayMs: number;
}

export type IpLookupChannel = "ip2location" | "maxmind" | "db-ip" | "ip-api";

export interface IpChannelSettings {
  channel: IpLookupChannel;
}

export type WebRtcProxyMode = "proxy_ip" | "disable_non_proxied_udp_only" | "real";

export interface WebRtcSettings {
  mode: WebRtcProxyMode;
}

export interface DownloadSettings {
  askBeforeDownload: boolean;
}

export interface CacheManagementSettings {
  cacheDir: string;
  autoCleanEnabled: boolean;
  autoCleanDays: number;
}

export interface ExtensionShareSettings {
  enabled: boolean;
  secureCheck: boolean;
}

export const DEFAULT_STARTUP_PRESET: StartupPresetSettings = {
  startupMode: "last",
  startupUrls: ["https://www.google.com"],
  openAccountPlatformPage: false,
  stayOnDetectionPage: true,
  skipDetectionPage: false,
};

export const DEFAULT_TRANSLATE_SETTINGS: TranslateSettings = {
  googleTranslatePrompt: true,
};

export const DEFAULT_BROWSER_UI_LOCALE_SETTINGS: BrowserUiLocaleSettings = {
  mode: "fixed",
  locale: "zh-CN",
};

export const DEFAULT_ACCESS_CONTROL_PRESET: AccessControlPresetSettings = {
  localAccessEnabled: false,
  localAccessUrls: [],
  muteAudio: false,
  blockVideo: false,
  blockImagesOverKbEnabled: false,
  blockImagesOverKb: 10,
};

export const DEFAULT_SIMULATED_PASTE_SETTINGS: SimulatedPasteSettings = {
  enabled: false,
  minDelayMs: 50,
  maxDelayMs: 200,
};

export const DEFAULT_IP_CHANNEL_SETTINGS: IpChannelSettings = {
  channel: "ip2location",
};

export const DEFAULT_WEBRTC_SETTINGS: WebRtcSettings = {
  mode: "disable_non_proxied_udp_only",
};

export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = {
  askBeforeDownload: false,
};

export const DEFAULT_CACHE_MANAGEMENT_SETTINGS: CacheManagementSettings = {
  cacheDir: "",
  autoCleanEnabled: false,
  autoCleanDays: 30,
};

export const DEFAULT_EXTENSION_SHARE_SETTINGS: ExtensionShareSettings = {
  enabled: false,
  secureCheck: false,
};

export function normalizeStartupUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function parseStartupPreset(raw: unknown): StartupPresetSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      ...DEFAULT_STARTUP_PRESET,
      startupUrls: [...DEFAULT_STARTUP_PRESET.startupUrls],
    };
  }
  const r = obj as Record<string, unknown>;
  const startupMode: "last" | "urls" = r.startupMode === "urls" ? "urls" : "last";
  const rawUrls = Array.isArray(r.startupUrls) ? r.startupUrls : [];
  const normalizedUrls = rawUrls
    .map((u) => (typeof u === "string" ? normalizeStartupUrl(u) : null))
    .filter((u): u is string => Boolean(u))
    .slice(0, 20);
  return {
    startupMode,
    startupUrls: normalizedUrls.length > 0 ? normalizedUrls : [...DEFAULT_STARTUP_PRESET.startupUrls],
    openAccountPlatformPage: r.openAccountPlatformPage === true,
    stayOnDetectionPage: r.stayOnDetectionPage !== false,
    skipDetectionPage: r.skipDetectionPage === true,
  };
}

export function parseTranslateSettings(raw: unknown): TranslateSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_TRANSLATE_SETTINGS };
  }
  const r = obj as Record<string, unknown>;
  return {
    googleTranslatePrompt: r.googleTranslatePrompt !== false,
  };
}

const BROWSER_UI_LOCALE_ALIASES: Record<string, string> = {
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  "zh-hans": "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-TW",
  "zh-hant": "zh-TW",
  en: "en-US",
  "en-us": "en-US",
  "en-gb": "en-GB",
  ja: "ja",
  "ja-jp": "ja",
  ko: "ko",
  "ko-kr": "ko",
  de: "de",
  "de-de": "de",
  fr: "fr",
  "fr-fr": "fr",
  es: "es",
  "es-es": "es",
  ru: "ru",
  "ru-ru": "ru",
  "pt-br": "pt-BR",
};

export function normalizeBrowserUiLocale(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_BROWSER_UI_LOCALE_SETTINGS.locale;
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return DEFAULT_BROWSER_UI_LOCALE_SETTINGS.locale;
  const alias = BROWSER_UI_LOCALE_ALIASES[cleaned.toLowerCase()];
  if (alias) return alias;
  const supported = SUPPORTED_BROWSER_UI_LOCALES.find((item) => item.toLowerCase() === cleaned.toLowerCase());
  if (supported) return supported;
  if (/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(cleaned) && cleaned.length <= 24) {
    return cleaned;
  }
  return DEFAULT_BROWSER_UI_LOCALE_SETTINGS.locale;
}

export function parseBrowserUiLocaleSettings(raw: unknown): BrowserUiLocaleSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_BROWSER_UI_LOCALE_SETTINGS };
  }
  const r = obj as Record<string, unknown>;
  const mode: BrowserUiLocaleMode = r.mode === "follow_fingerprint" ? "follow_fingerprint" : "fixed";
  return {
    mode,
    locale: normalizeBrowserUiLocale(r.locale),
  };
}

export function acceptLanguagesForLocale(locale: string): string {
  const clean = locale.trim().replace(/_/g, "-");
  if (!clean) return "";
  const dash = clean.indexOf("-");
  if (dash > 0) {
    const base = clean.slice(0, dash);
    if (base && base.toLowerCase() !== clean.toLowerCase()) {
      return `${clean},${base}`;
    }
  }
  return clean;
}

export function normalizeLocalAccessEntries(input: unknown): string[] {
  const items = Array.isArray(input)
    ? input.map((v) => String(v ?? ""))
    : typeof input === "string"
      ? input.split(/[\r\n,;]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let s = item.trim().toLowerCase();
    if (!s) continue;
    if (s.includes("://")) {
      try {
        s = new URL(s).hostname.toLowerCase();
      } catch {
        continue;
      }
    } else if (!/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(s) && !(s.includes(":") && /\/\d{1,3}$/.test(s))) {
      const slash = s.indexOf("/");
      if (slash >= 0) s = s.slice(0, slash);
    }
    s = s.trim();
    if (!s || s.length > 255 || !/^[a-z0-9.*_:\/\[\]-]+$/.test(s)) continue;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
    if (out.length >= 200) break;
  }
  return out;
}

export function parseAccessControlPreset(raw: unknown): AccessControlPresetSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      ...DEFAULT_ACCESS_CONTROL_PRESET,
      localAccessUrls: [],
    };
  }
  const r = obj as Record<string, unknown>;
  const kbRaw = Number(r.blockImagesOverKb);
  const kb = Number.isFinite(kbRaw) && kbRaw >= 1 && kbRaw <= 102_400 ? Math.round(kbRaw) : 10;
  return {
    localAccessEnabled: r.localAccessEnabled === true,
    localAccessUrls: normalizeLocalAccessEntries(r.localAccessUrls),
    muteAudio: r.muteAudio === true,
    blockVideo: r.blockVideo === true,
    blockImagesOverKbEnabled: r.blockImagesOverKbEnabled === true,
    blockImagesOverKb: kb,
  };
}

export function parseSimulatedPasteSettings(raw: unknown): SimulatedPasteSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_SIMULATED_PASTE_SETTINGS };
  }
  const r = obj as Record<string, unknown>;
  const rawMin = Number(r.minDelayMs);
  const rawMax = Number(r.maxDelayMs);
  const minDelayMs = Number.isFinite(rawMin) ? Math.max(0, Math.min(10_000, Math.round(rawMin))) : DEFAULT_SIMULATED_PASTE_SETTINGS.minDelayMs;
  const maxCandidate = Number.isFinite(rawMax) ? Math.max(0, Math.min(10_000, Math.round(rawMax))) : DEFAULT_SIMULATED_PASTE_SETTINGS.maxDelayMs;
  const maxDelayMs = Math.max(minDelayMs, maxCandidate);
  return {
    enabled: r.enabled === true,
    minDelayMs,
    maxDelayMs,
  };
}

export function normalizeIpLookupChannel(raw: unknown): IpLookupChannel | undefined {
  if (raw === "ip2location" || raw === "maxmind" || raw === "db-ip" || raw === "ip-api") {
    return raw;
  }
  return undefined;
}

export function parseIpChannelSettings(raw: unknown): IpChannelSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_IP_CHANNEL_SETTINGS };
  }
  const ch = normalizeIpLookupChannel((obj as Record<string, unknown>).channel);
  return {
    channel: ch ?? DEFAULT_IP_CHANNEL_SETTINGS.channel,
  };
}

export function parseDownloadSettings(raw: unknown): DownloadSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_DOWNLOAD_SETTINGS };
  }
  return {
    askBeforeDownload: (obj as Record<string, unknown>).askBeforeDownload === true,
  };
}

export function parseExtensionShareSettings(raw: unknown): ExtensionShareSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_EXTENSION_SHARE_SETTINGS };
  }
  const r = obj as Record<string, unknown>;
  const enabled = r.enabled === true;
  return {
    enabled,
    secureCheck: enabled ? r.secureCheck === true : false,
  };
}

export function parseCacheManagementSettings(raw: unknown, fallbackDir = ""): CacheManagementSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  const fallback = typeof fallbackDir === "string" ? fallbackDir.trim() : "";
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      ...DEFAULT_CACHE_MANAGEMENT_SETTINGS,
      cacheDir: fallback,
    };
  }
  const r = obj as Record<string, unknown>;
  const rawDir = typeof r.cacheDir === "string" ? r.cacheDir.trim() : "";
  const rawDays = Number(r.autoCleanDays);
  const autoCleanDays = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 1000
    ? Math.round(rawDays)
    : DEFAULT_CACHE_MANAGEMENT_SETTINGS.autoCleanDays;
  return {
    cacheDir: rawDir || fallback,
    autoCleanEnabled: r.autoCleanEnabled === true,
    autoCleanDays,
  };
}

export function accessControlFromPreset(preset: AccessControlPresetSettings): ProfileAccessControl | undefined {
  const muteAudio = preset.muteAudio;
  const blockVideo = preset.blockVideo;
  const blockImagesOverKb = preset.blockImagesOverKbEnabled ? Math.max(1, Math.round(preset.blockImagesOverKb)) : 0;
  if (!muteAudio && !blockVideo && blockImagesOverKb <= 0) return undefined;
  return {
    ...(muteAudio ? { muteAudio: true } : {}),
    ...(blockVideo ? { blockVideo: true } : {}),
    ...(blockImagesOverKb > 0 ? { blockImagesOverKb } : {}),
  };
}

/** Parse dotted-quad IPv4 to uint32 for CIDR matching. */
function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

export function normalizeWebRtcProxyMode(raw: unknown): WebRtcProxyMode | undefined {
  if (raw === "proxy_ip" || raw === "disable_non_proxied_udp_only" || raw === "real") return raw;
  return undefined;
}

export function parseWebRtcSettings(raw: unknown): WebRtcSettings {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ...DEFAULT_WEBRTC_SETTINGS };
  }
  const r = obj as Record<string, unknown>;
  return {
    mode: normalizeWebRtcProxyMode(r.mode) ?? DEFAULT_WEBRTC_SETTINGS.mode,
  };
}

/** Check whether a hostname or IPv4 address matches any configured Local Access rule (host, wildcard, or IPv4 CIDR). */
export function matchesLocalAccessRule(host: string, rules: readonly string[]): boolean {
  const cleanHost = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!cleanHost || rules.length === 0) return false;
  const hostIp = parseIpv4(cleanHost);
  for (const rawRule of rules) {
    let rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    const cidr = rule.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
    if (cidr) {
      if (hostIp !== null) {
        const netIp = parseIpv4(cidr[1]!);
        const prefix = Number(cidr[2]);
        if (netIp !== null && prefix >= 0 && prefix <= 32) {
          const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
          if ((hostIp & mask) === (netIp & mask)) return true;
        }
      }
      continue;
    }
    // Strip port if rule specifies host:port while matching host only
    const portIdx = rule.lastIndexOf(":");
    if (portIdx > 0 && !rule.includes("]")) {
      const maybePort = rule.slice(portIdx + 1);
      if (/^\d+$/.test(maybePort)) rule = rule.slice(0, portIdx);
    }
    rule = rule.replace(/^\[|\]$/g, "");
    if (!rule) continue;
    if (rule === cleanHost) return true;
    if (rule.startsWith("*.")) {
      const bare = rule.slice(2);
      if (cleanHost === bare || cleanHost.endsWith(`.${bare}`)) return true;
    } else if (rule.includes("*")) {
      const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      if (new RegExp(`^${escaped}$`).test(cleanHost)) return true;
    } else if (cleanHost.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}
