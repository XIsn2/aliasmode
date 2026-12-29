import { createHash } from "node:crypto";

/**
 * 88-country GeoIP -> primary BCP-47 locale mapping aligned with JamesZhaoY/jinghong
 * (`gateway/proxy_pool_server.py`) so we never fabricate invalid locale tags.
 */
export const TEMP_ENV_COUNTRY_LOCALE_MAP: Readonly<Record<string, string>> = {
  US: "en-US", GB: "en-GB", UK: "en-GB", CA: "en-CA", AU: "en-AU", NZ: "en-NZ",
  IE: "en-IE", SG: "en-SG", IN: "en-IN", PH: "en-PH", ZA: "en-ZA", NG: "en-NG",
  KE: "en-KE", GH: "en-GH", MT: "en-MT", DE: "de-DE", AT: "de-AT", CH: "de-CH",
  FR: "fr-FR", LU: "fr-LU", BE: "nl-BE", NL: "nl-NL", ES: "es-ES", MX: "es-MX",
  AR: "es-AR", CL: "es-CL", CO: "es-CO", PE: "es-PE", VE: "es-VE", EC: "es-EC",
  UY: "es-UY", CR: "es-CR", PA: "es-PA", IT: "it-IT", PT: "pt-PT", BR: "pt-BR",
  JP: "ja-JP", KR: "ko-KR", TW: "zh-TW", HK: "zh-HK", MO: "zh-MO", CN: "zh-CN",
  VN: "vi-VN", TH: "th-TH", ID: "id-ID", MY: "ms-MY", KH: "km-KH", LA: "lo-LA",
  MM: "my-MM", LK: "si-LK", NP: "ne-NP", BD: "bn-BD", PK: "ur-PK", AE: "ar-AE",
  SA: "ar-SA", EG: "ar-EG", QA: "ar-QA", KW: "ar-KW", BH: "ar-BH", OM: "ar-OM",
  JO: "ar-JO", MA: "ar-MA", TN: "ar-TN", DZ: "ar-DZ", IL: "he-IL", TR: "tr-TR",
  PL: "pl-PL", RU: "ru-RU", KZ: "ru-KZ", UA: "uk-UA", CZ: "cs-CZ", SK: "sk-SK",
  HU: "hu-HU", RO: "ro-RO", BG: "bg-BG", GR: "el-GR", CY: "el-CY", SE: "sv-SE",
  NO: "nb-NO", FI: "fi-FI", DK: "da-DK", IS: "is-IS", HR: "hr-HR", RS: "sr-RS",
  SI: "sl-SI", LT: "lt-LT", LV: "lv-LV", EE: "et-EE",
};

/**
 * Legacy/deprecated V8 & CLDR timezone equivalence groups (aligned with jinghong).
 */
const TIMEZONE_EQUIV_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["UTC", "Etc/UTC", "Etc/GMT", "GMT"]),
  new Set(["Asia/Ho_Chi_Minh", "Asia/Saigon"]),
  new Set(["Asia/Kolkata", "Asia/Calcutta"]),
  new Set(["Asia/Kathmandu", "Asia/Katmandu"]),
  new Set(["Asia/Yangon", "Asia/Rangoon"]),
  new Set(["Asia/Macau", "Asia/Macao"]),
  new Set(["Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin"]),
  new Set(["Asia/Makassar", "Asia/Ujung_Pandang"]),
  new Set(["Europe/Kyiv", "Europe/Kiev", "Europe/Uzhgorod", "Europe/Zaporozhye"]),
  new Set(["America/Argentina/Buenos_Aires", "America/Buenos_Aires"]),
  new Set(["America/Indiana/Indianapolis", "America/Indianapolis"]),
  new Set(["America/Nuuk", "America/Godthab"]),
];

export const OS_FONT_WHITELIST: Readonly<Record<"win" | "mac" | "linux", ReadonlySet<string>>> = {
  win: new Set([
    "arial", "arial black", "bahnschrift", "calibri", "cambria", "candara",
    "comic sans ms", "consolas", "constantia", "corbel", "courier new",
    "ebrima", "franklin gothic medium", "georgia", "impact", "lucida console",
    "malgun gothic", "meiryo", "microsoft jhenghei", "microsoft yahei",
    "ms gothic", "palatino linotype", "segoe ui", "segoe ui emoji",
    "simsun", "tahoma", "times new roman", "trebuchet ms", "verdana", "yu gothic",
  ]),
  mac: new Set([
    "american typewriter", "andale mono", "arial", "arial black", "avenir",
    "avenir next", "baskerville", "chalkboard", "cochin", "comic sans ms",
    "copperplate", "courier new", "didot", "futura", "geneva", "georgia",
    "gill sans", "helvetica", "helvetica neue", "hiragino sans", "menlo",
    "monaco", "optima", "palatino", "pingfang sc", "san francisco",
    "sf pro text", "tahoma", "times new roman", "trebuchet ms", "verdana",
  ]),
  linux: new Set([
    "arial", "bitstream vera sans", "cantarell", "courier new", "dejavu sans",
    "dejavu sans mono", "dejavu serif", "droid sans", "free sans", "liberation mono",
    "liberation sans", "liberation serif", "noto color emoji", "noto sans",
    "noto sans cjk sc", "noto serif", "roboto", "times new roman", "ubuntu",
  ]),
};

/** Signature fonts strongly indicative of a different host OS. */
export const OS_SIGNATURE_FONTS: Readonly<Record<"win" | "mac" | "linux", readonly string[]>> = {
  win: ["Segoe UI", "Calibri", "Microsoft YaHei", "Consolas"],
  mac: ["Helvetica Neue", "PingFang SC", "Menlo", "Avenir Next"],
  linux: ["Ubuntu", "DejaVu Sans", "Liberation Sans", "Cantarell"],
};

export function resolveCountryLocale(countryCode?: string): string | undefined {
  if (!countryCode) return undefined;
  return TEMP_ENV_COUNTRY_LOCALE_MAP[countryCode.trim().toUpperCase()];
}

export function areTimezonesEquivalent(actualTz: string, expectedTz: string): boolean {
  const a = actualTz.trim();
  const b = expectedTz.trim();
  if (!a || !b) return false;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  return TIMEZONE_EQUIV_GROUPS.some((grp) => grp.has(a) && grp.has(b));
}

export function buildAcceptLanguage(locale: string): string {
  const clean = (String(locale || "en-US").trim() || "en-US").replace(/_/g, "-");
  const base = (clean.split("-", 1)[0] ?? "en").toLowerCase();
  if (base === "en") {
    return clean.includes("-") ? `${clean},en` : "en-US,en";
  }
  if (clean.toLowerCase() === base) {
    return `${base},en-US,en`;
  }
  return `${clean},${base},en-US,en`;
}

export function deriveTempEnvNoiseSeed(sessionId: string, exitIp?: string): string {
  const basis = exitIp && exitIp.trim()
    ? `mlionix-temp-env:${sessionId}:ip:${exitIp.trim()}`
    : `mlionix-temp-env:${sessionId}`;
  return createHash("sha256").update(basis).digest("hex").slice(0, 16);
}

export function extractChromeMajorVersion(ua: string): string {
  const m = ua.match(/(?:Chrome|Chromium)\/(\d+)/i);
  return m?.[1] ?? "143";
}

export function navigatorPlatformForOs(os: "win" | "mac" | "linux"): string {
  if (os === "mac") return "MacIntel";
  if (os === "linux") return "Linux x86_64";
  return "Win32";
}

export function clientHintsPlatformForOs(os: "win" | "mac" | "linux"): {
  platform: string;
  platformVersion: string;
  architecture: string;
  bitness: string;
} {
  if (os === "mac") {
    return { platform: "macOS", platformVersion: "15.2.0", architecture: "arm", bitness: "64" };
  }
  if (os === "linux") {
    return { platform: "Linux", platformVersion: "", architecture: "x86", bitness: "64" };
  }
  return { platform: "Windows", platformVersion: "15.0.0", architecture: "x86", bitness: "64" };
}

export function buildChromeUaMetadata(
  os: "win" | "mac" | "linux",
  ua: string,
  cpuArchOverride?: string,
): Record<string, unknown> {
  const major = extractChromeMajorVersion(ua);
  const fullVer = `${major}.0.0.0`;
  const ch = clientHintsPlatformForOs(os);
  const arch = cpuArchOverride === "x86" || cpuArchOverride === "arm" ? cpuArchOverride : ch.architecture;
  return {
    brands: [
      { brand: "Google Chrome", version: major },
      { brand: "Chromium", version: major },
      { brand: "Not/A)Brand", version: "8" },
    ],
    fullVersion: fullVer,
    fullVersionList: [
      { brand: "Google Chrome", version: fullVer },
      { brand: "Chromium", version: fullVer },
      { brand: "Not/A)Brand", version: "8.0.0.0" },
    ],
    platform: ch.platform,
    platformVersion: ch.platformVersion,
    architecture: arch,
    bitness: ch.bitness,
    model: "",
    mobile: false,
    wow64: false,
    formFactors: ["Desktop"],
  };
}

export function buildChromeUaOverridePayload(
  os: "win" | "mac" | "linux",
  ua: string,
  locale: string,
  cpuArchOverride?: string,
): Record<string, unknown> {
  return {
    userAgent: ua,
    acceptLanguage: buildAcceptLanguage(locale),
    platform: navigatorPlatformForOs(os),
    userAgentMetadata: buildChromeUaMetadata(os, ua, cpuArchOverride),
  };
}

/**
 * Evaluate whether any detected fonts appear exclusively foreign to the target OS.
 */
export function evaluateFontConsistency(
  targetOs: "win" | "mac" | "linux",
  detectedFonts: readonly string[],
): { crossOsFonts: string[]; matched: boolean } {
  const allow = OS_FONT_WHITELIST[targetOs];
  const foreign: string[] = [];
  for (const font of detectedFonts) {
    const clean = font.trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (allow.has(low)) continue;
    // Flag only signature fonts from OTHER OSes so harmless extra system fonts do not false-positive.
    const fromOtherOs = (["win", "mac", "linux"] as const)
      .filter((k) => k !== targetOs)
      .some((k) => OS_SIGNATURE_FONTS[k].some((sig) => sig.toLowerCase() === low));
    if (fromOtherOs) foreign.push(clean);
  }
  return { crossOsFonts: [...new Set(foreign)], matched: foreign.length === 0 };
}

/**
 * Read-only self-check JS probe aligned with jinghong (`FINGERPRINT_SELF_CHECK_JS`).
 * Never mutates any browser property.
 */
export function buildTempEnvSelfCheckJs(checkWebrtc: boolean): string {
  return `(async () => {
    const out = {
      language: navigator.language || "",
      languages: Array.isArray(navigator.languages) ? navigator.languages.slice(0, 8) : [],
      timezone: "",
      screenWidth: Number(screen.width || 0),
      screenHeight: Number(screen.height || 0),
      availWidth: Number(screen.availWidth || 0),
      availHeight: Number(screen.availHeight || 0),
      innerWidth: Number(window.innerWidth || 0),
      innerHeight: Number(window.innerHeight || 0),
      outerWidth: Number(window.outerWidth || 0),
      outerHeight: Number(window.outerHeight || 0),
      dpr: Number(window.devicePixelRatio || 1),
      hardwareConcurrency: Number(navigator.hardwareConcurrency || 0),
      userAgent: String(navigator.userAgent || ""),
      platform: String(navigator.platform || ""),
      uaDataPlatform: "",
      uaDataPlatformVersion: "",
      uaDataArchitecture: "",
      uaDataBitness: "",
      uaDataBrands: [],
      webglAvailable: false,
      webgl2Available: false,
      webglVendor: "",
      webglRenderer: "",
      webrtcPrivateIps: [],
      detectedFonts: [],
    };
    try {
      out.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch {}
    try {
      if (navigator.userAgentData) {
        out.uaDataPlatform = String(navigator.userAgentData.platform || "");
        if (Array.isArray(navigator.userAgentData.brands)) {
          out.uaDataBrands = navigator.userAgentData.brands.map((b) => ({
            brand: String(b.brand || ""),
            version: String(b.version || ""),
          }));
        }
        if (typeof navigator.userAgentData.getHighEntropyValues === "function") {
          const he = await navigator.userAgentData.getHighEntropyValues(["architecture", "bitness", "platformVersion"]);
          if (he && typeof he === "object") {
            out.uaDataArchitecture = String(he.architecture || "");
            out.uaDataBitness = String(he.bitness || "");
            out.uaDataPlatformVersion = String(he.platformVersion || "");
          }
        }
      }
    } catch {}
    try {
      const c1 = document.createElement("canvas");
      const gl = c1.getContext("webgl") || c1.getContext("experimental-webgl");
      out.webglAvailable = Boolean(gl);
      const c2 = document.createElement("canvas");
      out.webgl2Available = Boolean(c2.getContext("webgl2"));
      if (gl) {
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        if (dbg) {
          out.webglVendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || "");
          out.webglRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "");
        } else {
          out.webglVendor = String(gl.getParameter(gl.VENDOR) || "");
          out.webglRenderer = String(gl.getParameter(gl.RENDERER) || "");
        }
      }
    } catch {}
    try {
      const probeCanvas = document.createElement("canvas");
      const ctx = probeCanvas.getContext("2d");
      if (ctx) {
        const testStr = "mmmmmmmmmmlli123";
        const base = {};
        for (const fallback of ["monospace", "sans-serif"]) {
          ctx.font = "72px " + fallback;
          base[fallback] = ctx.measureText(testStr).width;
        }
        const candidates = [
          "Segoe UI", "Calibri", "Microsoft YaHei", "Consolas",
          "Helvetica Neue", "PingFang SC", "Menlo", "Avenir Next",
          "Ubuntu", "DejaVu Sans", "Liberation Sans", "Cantarell",
        ];
        for (const fontName of candidates) {
          let hit = false;
          for (const fallback of ["monospace", "sans-serif"]) {
            ctx.font = '72px "' + fontName + '", ' + fallback;
            if (ctx.measureText(testStr).width !== base[fallback]) {
              hit = true;
              break;
            }
          }
          if (hit) out.detectedFonts.push(fontName);
        }
      }
    } catch {}
    if (${checkWebrtc ? "true" : "false"} && typeof RTCPeerConnection === "function") {
      try {
        const ips = new Set();
        const pc = new RTCPeerConnection({ iceServers: [] });
        pc.createDataChannel("diag");
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 450);
          pc.onicecandidate = (ev) => {
            if (!ev || !ev.candidate) {
              clearTimeout(timer);
              resolve();
              return;
            }
            const cand = String(ev.candidate.candidate || "");
            const matches = cand.match(/(?:[0-9]{1,3}\\.){3}[0-9]{1,3}|[a-f0-9:]+:[a-f0-9:]+/gi) || [];
            for (const ip of matches) {
              if (!ip || ip.endsWith(".local")) continue;
              const low = ip.toLowerCase();
              const isLoop = low === "127.0.0.1" || low === "0.0.0.0" || low === "::1" || low === "::";
              const isPrivateV4 = /^(10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[01])\\.|169\\.254\\.)/.test(low);
              const isPrivateV6 = /^(fe80:|fc|fd)/.test(low);
              if (!isLoop && (isPrivateV4 || isPrivateV6)) ips.add(ip);
            }
          };
          pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        pc.close();
        out.webrtcPrivateIps = Array.from(ips).slice(0, 8);
      } catch {}
    }
    return out;
  })()`;
}

const INTERNAL_URL_PREFIXES = ["devtools://", "chrome-extension://", "chrome://", "edge://", "about:blank"];

function isInternalTargetUrl(url: string): boolean {
  if (!url) return false;
  return INTERNAL_URL_PREFIXES.some((p) => url.startsWith(p));
}

export interface TempEnvCdpStealthOptions {
  browserWsUrl: string;
  os: "win" | "mac" | "linux";
  ua: string;
  locale: string;
  timezone: string;
  hardwareConcurrency: number;
  cpuArchOverride?: string;
  log?: (msg: string) => void;
}

/**
 * Browser-level CDP auto-attach guard that keeps User-Agent, Client Hints, Locale, Timezone,
 * and hardwareConcurrency synchronized across pages, iframes, DedicatedWorkers, SharedWorkers,
 * and ServiceWorkers before their scripts execute (aligned with jinghong's ChromeManager dual-CDP).
 */
export class TempEnvCdpStealthGuard {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private closed = false;
  private connected = false;
  private attachedTargets = 0;
  private syncedWorkers = 0;
  private readonly pending = new Map<number, {
    resolve: (v: any) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private readonly syncedSessions = new Set<string>();

  constructor(private readonly opts: TempEnvCdpStealthOptions) {}

  async start(): Promise<void> {
    if (this.closed || !this.opts.browserWsUrl.startsWith("ws")) return;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.opts.browserWsUrl);
      this.ws = ws;
      const openTimer = setTimeout(() => {
        if (!this.connected) {
          this.close();
          reject(new Error("CDP stealth guard connect timeout"));
        }
      }, 4500);
      ws.onopen = async () => {
        clearTimeout(openTimer);
        this.connected = true;
        try {
          await this.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
          await this.send("Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true,
          });
          // Sync any targets that already existed before auto-attach armed.
          const targetsRes = await this.send("Target.getTargets", {}).catch(() => null);
          const list: Array<{ targetId?: string; type?: string; url?: string }> =
            Array.isArray(targetsRes?.targetInfos) ? targetsRes.targetInfos : [];
          for (const t of list) {
            if (!t.targetId || isInternalTargetUrl(t.url ?? "")) continue;
            if (t.type === "page" || t.type === "iframe" || t.type === "worker" || t.type === "shared_worker" || t.type === "service_worker") {
              void this.attachAndSyncTarget(t.targetId, t.type);
            }
          }
          resolve();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      ws.onmessage = (ev) => {
        if (this.closed) return;
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (typeof msg?.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else entry.resolve(msg.result);
          }
          return;
        }
        if (msg?.method === "Target.attachedToTarget" && msg.params) {
          const sessionId = String(msg.params.sessionId ?? "");
          const waiting = Boolean(msg.params.waitingForDebugger);
          const info = msg.params.targetInfo ?? {};
          const targetType = String(info.type ?? "");
          const targetUrl = String(info.url ?? "");
          if (sessionId) {
            void this.handleAttached(sessionId, targetType, targetUrl, waiting);
          }
        } else if (msg?.method === "Target.detachedFromTarget" && msg.params?.sessionId) {
          this.syncedSessions.delete(String(msg.params.sessionId));
        }
      };
      ws.onerror = () => {
        clearTimeout(openTimer);
        if (!this.connected) reject(new Error("CDP stealth guard websocket error"));
      };
      ws.onclose = () => {
        clearTimeout(openTimer);
        this.connected = false;
        this.failPending(new Error("CDP stealth guard disconnected"));
      };
    });
  }

  private async attachAndSyncTarget(targetId: string, targetType: string): Promise<void> {
    try {
      const res = await this.send("Target.attachToTarget", { targetId, flatten: true });
      const sid = String(res?.sessionId ?? "");
      if (sid && !this.syncedSessions.has(sid)) {
        await this.applyOverrides(sid, targetType);
      }
    } catch {}
  }

  private async handleAttached(
    sessionId: string,
    targetType: string,
    targetUrl: string,
    waitingForDebugger: boolean,
  ): Promise<void> {
    try {
      if (isInternalTargetUrl(targetUrl)) return;
      if (
        targetType === "page" ||
        targetType === "iframe" ||
        targetType === "worker" ||
        targetType === "shared_worker" ||
        targetType === "service_worker"
      ) {
        await this.applyOverrides(sessionId, targetType);
      }
    } finally {
      if (waitingForDebugger) {
        await this.send("Runtime.runIfWaitingForDebugger", {}, sessionId, 800).catch(() => {});
      }
    }
  }

  private async applyOverrides(sessionId: string, targetType: string): Promise<void> {
    if (this.closed || this.syncedSessions.has(sessionId)) return;
    this.syncedSessions.add(sessionId);
    const uaPayload = buildChromeUaOverridePayload(
      this.opts.os,
      this.opts.ua,
      this.opts.locale,
      this.opts.cpuArchOverride,
    );
    await Promise.allSettled([
      this.send("Emulation.setUserAgentOverride", uaPayload, sessionId, 1200),
      this.send("Emulation.setLocaleOverride", { locale: this.opts.locale }, sessionId, 1200),
      this.send("Emulation.setTimezoneOverride", { timezoneId: this.opts.timezone }, sessionId, 1200),
      this.send(
        "Emulation.setHardwareConcurrencyOverride",
        { hardwareConcurrency: Math.max(1, Math.round(this.opts.hardwareConcurrency)) },
        sessionId,
        1200,
      ),
    ]);
    this.attachedTargets += 1;
    if (targetType === "worker" || targetType === "shared_worker" || targetType === "service_worker") {
      this.syncedWorkers += 1;
    }
  }

  private send(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 2500,
  ): Promise<any> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP stealth guard not open"));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private failPending(err: Error): void {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  getStats(): { connected: boolean; attachedTargets: number; syncedWorkers: number } {
    return {
      connected: this.connected && !this.closed,
      attachedTargets: this.attachedTargets,
      syncedWorkers: this.syncedWorkers,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.failPending(new Error("CDP stealth guard closed"));
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    this.syncedSessions.clear();
  }
}

async function withRawTempCdp<T>(
  browserWsUrl: string,
  fn: (send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>) => Promise<T>,
  timeoutMs = 4000,
): Promise<T> {
  const ws = new WebSocket(browserWsUrl);
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const cleanup = () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error("CDP closed"));
    }
    pending.clear();
    try { ws.close(); } catch {}
  };
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { cleanup(); reject(new Error("CDP connect timeout")); }, timeoutMs);
    ws.onopen = () => { clearTimeout(t); resolve(); };
    ws.onerror = () => { clearTimeout(t); cleanup(); reject(new Error("CDP connect error")); };
  });
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg?.id === "number") {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      }
    } catch {}
  };
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => {
    const id = nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP ${method} timeout`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify(payload));
    });
  };
  try {
    return await fn(send);
  } finally {
    cleanup();
  }
}

export async function bringTempWindowToFront(browserWsUrl: string): Promise<void> {
  await withRawTempCdp(browserWsUrl, async (send) => {
    const targetsRes = await send("Target.getTargets");
    const list: Array<{ targetId?: string; type?: string; url?: string }> =
      Array.isArray(targetsRes?.targetInfos) ? targetsRes.targetInfos : [];
    const page = list.find((t) => t.type === "page" && t.targetId && !(t.url ?? "").startsWith("devtools://"));
    if (!page?.targetId) throw new Error("No active page target found");
    const win = await send("Browser.getWindowForTarget", { targetId: page.targetId });
    if (win?.windowId != null) {
      await send("Browser.setWindowBounds", { windowId: win.windowId, bounds: { windowState: "normal" } });
    }
    const attached = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    if (attached?.sessionId) {
      await send("Page.bringToFront", {}, attached.sessionId).catch(() => {});
    }
  });
}

export async function insertTempClipboardText(browserWsUrl: string, text: string): Promise<void> {
  await withRawTempCdp(browserWsUrl, async (send) => {
    const targetsRes = await send("Target.getTargets");
    const list: Array<{ targetId?: string; type?: string; url?: string }> =
      Array.isArray(targetsRes?.targetInfos) ? targetsRes.targetInfos : [];
    const page = list.find((t) => t.type === "page" && t.targetId && !(t.url ?? "").startsWith("devtools://"));
    if (!page?.targetId) throw new Error("No active page target found");
    const attached = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const sid = attached?.sessionId;
    if (!sid) throw new Error("Failed to attach to page target");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sid).catch(() => {});
    await send("Input.insertText", { text }, sid);
  });
}
