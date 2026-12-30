/**
 * Deterministic fingerprint derivation for CloakBrowser launches.
 *
 * Every value here is a pure function of the stored profile. The same profile
 * always yields the same seed and the same launch flags — there is no
 * randomness and no per-launch mutation. This is the manager-side equivalent
 * of the AdsPower invariant "launch with the profile state that already
 * exists; do not rewrite it".
 *
 * Flag names follow the CloakBrowser CLI:
 *   --fingerprint=SEED
 *   --fingerprint-platform=windows|macos|linux
 *   --fingerprint-screen-width=N / --fingerprint-screen-height=N
 */

import { availableParallelism, totalmem } from "node:os";
import type { Profile, ProfileEngine, ProfileHardware, ProfilePrivacyControls } from "./types.ts";
import { proxyUrl } from "./proxy.ts";

/** FNV-1a 32-bit hash → positive integer. Stable across runs and platforms. */
export function deterministicSeed(profileId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < profileId.length; i++) {
    h ^= profileId.charCodeAt(i);
    // 32-bit FNV prime multiply via shifts to stay in integer range.
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  // Keep it well clear of 0 so a seed is always "set".
  return h === 0 ? 1 : h;
}

/** One well-mixed fraction in [0, 1) from a profile seed (Mulberry32). */
export function seedFraction(seed: number): number {
  let mixed = (seed + 0x6d2b79f5) >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
}

// Logical processor counts of current desktop and laptop computers; repeats set the odds.
const CORE_COUNTS = [8, 8, 8, 12, 12, 12, 16, 16, 20, 24] as const;
// navigator.deviceMemory only exposes these buckets (GiB); Chromium rounds anything else to one of them.
const DEVICE_MEMORY_BUCKETS = [2, 4, 8, 16, 32] as const;

/** Choose the hardware that a new CloakBrowser profile reports on every computer. */
export function generateProfileHardware(seed: number): ProfileHardware {
  // The extra constant keeps this draw apart from other values drawn from the same seed.
  return { cores: CORE_COUNTS[Math.floor(seedFraction(seed ^ 0x9e3779b9) * CORE_COUNTS.length)]! };
}

/** Hardware GPU entry reported by the host Chromium capability cluster probe. */
export interface ServableGpuEntry {
  vendor: string;
  renderer: string;
  label: string;
  tier: "entry" | "mid" | "high";
  anchor?: string;
}

const ENTRY_GPU_RE = /\b(UHD|Iris|HD Graphics|Vega|GTX\s*1050|GTX\s*1650|RTX\s*3050|RTX\s*2060|RX\s*550|RX\s*560|RX\s*6400|RX\s*6500)\b/i;
const HIGH_GPU_RE = /\b(RTX\s*(3070|3080|3090|4070|4080|4090|5070|5080|5090|A2000|A4000|A4500|A5000|A6000)|GTX\s*1080|RX\s*(6800|6900|6950|7800|7900))\b/i;

export function classifyGpuTier(renderer: string): "entry" | "mid" | "high" {
  if (ENTRY_GPU_RE.test(renderer)) return "entry";
  if (HIGH_GPU_RE.test(renderer)) return "high";
  return "mid";
}

/** Produce a compact human-readable label for a full ANGLE GPU renderer string. */
export function shortGpuLabel(renderer: string): string {
  let s = renderer.trim();
  const angleMatch = /^ANGLE\s*\([^,]+,\s*(.+?)\s*(?:Direct3D|OpenGL|Vulkan|Metal|D3D)/i.exec(s);
  if (angleMatch?.[1]) s = angleMatch[1];
  s = s.replace(/\s*\(0x[0-9a-fA-F]+\)/g, "").replace(/\s+/g, " ").trim();
  return s || renderer.trim();
}

/** Choose realistic CPU cores and memory buckets aligned to a GPU tier, clamped to host limits. */
export function coherentHardwareForGpu(
  gpu: { vendor: string; renderer: string; anchor?: string },
  seed: number,
  hostCores = availableParallelism(),
  hostMemoryGb = Math.floor(totalmem() / (1024 ** 3)),
): ProfileHardware {
  const tier = classifyGpuTier(gpu.renderer);
  const corePool = tier === "entry"
    ? [4, 6, 8]
    : tier === "high"
      ? [12, 16, 16, 20, 24]
      : [8, 8, 12, 16];
  const memPool = tier === "entry"
    ? [8, 8, 16]
    : tier === "high"
      ? [16, 32]
      : [16];
  const chosenCores = corePool[Math.floor(seedFraction(seed ^ 0x9e3779b9) * corePool.length)]!;
  const chosenMem = memPool[Math.floor(seedFraction(seed ^ 0x7f4a7c15) * memPool.length)]!;
  const maxHostCores = Math.max(2, Math.floor(hostCores) || 8);
  const cores = Math.min(chosenCores, maxHostCores);
  const deviceMemory = [...DEVICE_MEMORY_BUCKETS]
    .reverse()
    .find((bucket) => bucket <= chosenMem && bucket <= hostMemoryGb);
  return {
    cores,
    ...(deviceMemory !== undefined ? { deviceMemory } : {}),
    gpuVendor: gpu.vendor.trim(),
    gpuRenderer: gpu.renderer.trim(),
    ...(gpu.anchor?.trim() ? { gpuAnchor: gpu.anchor.trim() } : {}),
  };
}

/** Pick one servable GPU deterministically from a profile seed. */
export function pickDeterministicGpu(gpus: readonly ServableGpuEntry[], seed: number): ServableGpuEntry | null {
  if (!gpus.length) return null;
  return gpus[Math.floor(seedFraction(seed ^ 0x517cc1b7) * gpus.length)] ?? gpus[0] ?? null;
}

/** Validate stored hardware. CloakBrowser profiles always carry it; Chromium 155 from its first open; Firefox only when the user sets it. */
export function normalizeProfileHardware(value: unknown): ProfileHardware | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const record = typeof value === "object" && !Array.isArray(value)
    ? (value as { cores?: unknown; deviceMemory?: unknown; gpuVendor?: unknown; gpuRenderer?: unknown; gpuAnchor?: unknown })
    : undefined;
  const cores = record?.cores;
  if (typeof cores !== "number" || !Number.isInteger(cores) || cores < 1 || cores > 256) {
    throw new Error("unsupported profile hardware");
  }
  const deviceMemory = record?.deviceMemory;
  // navigator.deviceMemory only ever exposes 2, 4, 8, 16 or 32 GiB (Chromium rounds to these buckets).
  if (deviceMemory !== undefined && (typeof deviceMemory !== "number" || !DEVICE_MEMORY_BUCKETS.includes(deviceMemory as (typeof DEVICE_MEMORY_BUCKETS)[number]))) {
    throw new Error("unsupported profile hardware");
  }
  const cleanGpuField = (raw: unknown): string | undefined => {
    if (raw === undefined) return undefined;
    if (typeof raw !== "string") throw new Error("unsupported profile hardware");
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 256 || /[\x00-\x1f]/.test(trimmed)) {
      throw new Error("unsupported profile hardware");
    }
    return trimmed;
  };
  const gpuVendor = cleanGpuField(record?.gpuVendor);
  const gpuRenderer = cleanGpuField(record?.gpuRenderer);
  const gpuAnchor = cleanGpuField(record?.gpuAnchor);
  if ((gpuVendor !== undefined) !== (gpuRenderer !== undefined)) {
    throw new Error("unsupported profile hardware");
  }
  if (gpuAnchor !== undefined && (gpuAnchor.length > 128 || gpuVendor === undefined || gpuRenderer === undefined)) {
    throw new Error("unsupported profile hardware");
  }
  const keys = Object.keys(record!);
  if (keys.some((key) => key !== "cores" && key !== "deviceMemory" && key !== "gpuVendor" && key !== "gpuRenderer" && key !== "gpuAnchor")) {
    throw new Error("unsupported profile hardware");
  }
  return {
    cores,
    ...(deviceMemory !== undefined ? { deviceMemory } : {}),
    ...(gpuVendor !== undefined && gpuRenderer !== undefined ? { gpuVendor, gpuRenderer } : {}),
    ...(gpuAnchor !== undefined ? { gpuAnchor } : {}),
  };
}

/** The hardware after the user types a processor count, or clears it: CloakBrowser then draws its count from the seed again. */
export function editedProfileHardware(profile: Profile, cores: number | undefined): ProfileHardware | undefined {
  if (cores !== undefined) {
    // Keep stored device memory and GPU lock when only the processor count changes.
    return {
      cores,
      ...(profile.hardware?.deviceMemory !== undefined ? { deviceMemory: profile.hardware.deviceMemory } : {}),
      ...(profile.hardware?.gpuVendor && profile.hardware?.gpuRenderer
        ? {
            gpuVendor: profile.hardware.gpuVendor,
            gpuRenderer: profile.hardware.gpuRenderer,
            ...(profile.hardware.gpuAnchor ? { gpuAnchor: profile.hardware.gpuAnchor } : {}),
          }
        : {}),
    };
  }
  return (profile.engine ?? "chromium") === "chromium" && !profile.chromiumRuntime ? generateProfileHardware(profile.fingerprintSeed) : undefined;
}

/** Default launch window as fractions of the profile's screen: a tall two-thirds-width window. */
export const DEFAULT_WINDOW_WIDTH_SCALE = 0.65;
export const DEFAULT_WINDOW_HEIGHT_SCALE = 0.9;

/**
 * The OS window size for a screen. The floors stop a small screen (e.g. 1024 -> 666px)
 * from opening as an unusable sliver. The window is never larger than the screen, which
 * Chromium 155 refuses; a scaled display can make the screen smaller than the floors.
 */
export function launchWindowSize(
  screenWidth: number,
  screenHeight: number,
  widthScale = DEFAULT_WINDOW_WIDTH_SCALE,
  heightScale = DEFAULT_WINDOW_HEIGHT_SCALE,
): [number, number] {
  return [
    Math.min(screenWidth, Math.max(800, Math.round(screenWidth * widthScale))),
    Math.min(screenHeight, Math.max(480, Math.round(screenHeight * heightScale))),
  ];
}

/** Parse AdsPower "1680*1050" (or "1680x1050") → width/height; default 1920x1080. */
export function parseResolution(res: string): { width: number; height: number } {
  const m = (res ?? "").trim().match(/^(\d{3,5})\s*[*x×]\s*(\d{3,5})$/i);
  if (!m) return { width: 1920, height: 1080 };
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** Mobile UAs cannot be represented coherently by MlioNix's desktop browser. */
export function isMobileUserAgent(ua: string): boolean {
  return /\b(?:android|iphone|ipad|ipod|windows phone|mobile)\b/i.test(ua ?? "");
}

/** Infer a recognized desktop platform; blank/mobile/unknown UAs have no imported persona. */
export function platformFromUA(ua: string): "windows" | "macos" | "linux" | null {
  const s = (ua ?? "").toLowerCase();
  if (s.includes("mac os") || s.includes("macintosh")) return "macos";
  if (s.includes("linux") && !s.includes("android")) return "linux";
  if (s.includes("windows")) return "windows";
  return null;
}

/** The platform this host would present, recorded once at profile creation. */
export function hostPlatformOs(): "windows" | "macos" | "linux" {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return "linux";
}

/** Infer only architecture tokens that a desktop UA states explicitly. */
export function architectureFromUA(ua: string): "x64" | "arm64" | null {
  const s = (ua ?? "").toLowerCase();
  if (/\b(?:arm64|aarch64)\b/.test(s)) return "arm64";
  if (/\b(?:x86_64|x64|amd64|win64|wow64)\b/.test(s)) return "x64";
  return null;
}

/** Pull the Chrome major version (e.g. "143") out of a UA, or null. */
export function chromeMajorFromUA(ua: string): string | null {
  const m = (ua ?? "").match(/Chrome\/(\d+)/);
  return m ? m[1]! : null;
}

export type DesktopPersonaPlatform = "windows" | "macos";

export interface MobilePersonaConversion {
  profile: Profile;
  platform: DesktopPersonaPlatform;
  screenChanged: boolean;
}

const DESKTOP_SCREENS: ReadonlyArray<readonly [number, number]> = [
  [1920, 1080],
  [1536, 864],
  [1366, 768],
  [1440, 900],
  [1600, 900],
  [2560, 1440],
];

function mobilePersonaDesktopPlatform(ua: string): DesktopPersonaPlatform {
  // This deliberately follows the effective pre-hardening behavior. The old
  // platform classifier mapped Apple mobile UAs to macOS and defaulted Android
  // and Windows Phone to Windows. Keeping that family minimizes account-visible
  // discontinuity while replacing the impossible mobile claim.
  return /\b(?:iphone|ipad|ipod)\b|mac os/i.test(ua) ? "macos" : "windows";
}

function sourceChromiumMajor(ua: string): string {
  // Preserve the imported major when one exists. Current MlioNix does not
  // force it at launch; this only keeps the persisted/exported desktop UA
  // meaningful and remains compatible with older managers.
  return ua.match(/\b(?:Chrome|CriOS)\/(\d+)/i)?.[1] ?? "146";
}

function desktopUserAgent(platform: DesktopPersonaPlatform, sourceUa: string): string {
  const major = sourceChromiumMajor(sourceUa);
  if (platform === "macos") {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Convert an imported mobile persona into the closest coherent desktop one.
 *
 * This is intentionally a narrow, explicit migration: account credentials,
 * cookies, proxy, timezone, fingerprint seed, extensions and tags remain
 * untouched. A plausible landscape desktop screen is preserved; a phone/tablet
 * screen is replaced deterministically from the existing seed so retries are
 * idempotent and the result does not rotate between operators.
 */
export function convertMobilePersonaToDesktop(profile: Profile): MobilePersonaConversion {
  if (!isMobileUserAgent(profile.ua)) {
    throw new Error("profile does not have a mobile persona");
  }
  const platform = mobilePersonaDesktopPlatform(profile.ua);
  const plausibleDesktopScreen = profile.screenWidth >= 1024
    && profile.screenHeight >= 600
    && profile.screenWidth >= profile.screenHeight;
  const screen = plausibleDesktopScreen
    ? [profile.screenWidth, profile.screenHeight] as const
    : DESKTOP_SCREENS[profile.fingerprintSeed % DESKTOP_SCREENS.length]!;
  return {
    platform,
    screenChanged: !plausibleDesktopScreen,
    profile: {
      ...profile,
      ua: desktopUserAgent(platform, profile.ua),
      screenWidth: screen[0],
      screenHeight: screen[1],
    },
  };
}

/**
 * Build the deterministic CloakBrowser identity flags for a profile.
 *
 * Note: we deliberately do NOT force `--user-agent`. CloakBrowser regenerates
 * a UA from the fingerprint plus the native kernel version so that the UA and
 * UA Client Hints stay internally consistent; a flag-forced UA would desync
 * the two, which is itself a detection signal. We steer only the imported
 * desktop platform; an imported Chrome version must never override the real
 * kernel version because its APIs, renderer, codecs and network behavior do
 * not change with that cosmetic flag.
 */
export const DEFAULT_CLOSED_LOOPBACK_PORTS = "22,135,139,445,1433,3306,3389,5432,5900,6379,9222,27017";

/** Returns true when a Chromium version string is >= 159 (supports geolocation & closed-loopback-ports flags). */
export function isChromium159OrNewer(chromiumVersion?: string | null): boolean {
  if (!chromiumVersion) return false;
  const m = /^(\d+)/.exec(chromiumVersion.trim());
  return m ? Number(m[1]) >= 159 : false;
}

/** Strict allowlist validator for `--cipher-suite-blacklist`: comma-separated 4-hex-digit suites like `0x0001,0x0002`. */
export function sanitizeTlsCipherBlacklist(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const tokens = raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return null;
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (!/^0x[0-9a-fA-F]{4}$/.test(tok)) return null;
    const norm = "0x" + tok.slice(2).toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      cleaned.push(norm);
    }
  }
  return cleaned.length > 0 ? cleaned.join(",") : null;
}

/**
 * Validates comma-separated port numbers / ranges (`1..65535`) for `--mlionix-closed-loopback-ports`
 * and automatically splits/excludes `excludePorts` (such as MlioNix's own CDP debug port and local
 * proxy relay port) so port-scan protection never blocks MlioNix itself.
 */
export function sanitizeClosedLoopbackPorts(
  raw: string | null | undefined,
  excludePorts: number[] = [],
): string | null {
  const input = (raw && raw.trim()) ? raw.trim() : DEFAULT_CLOSED_LOOPBACK_PORTS;
  const exclude = new Set(excludePorts.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535));
  const ranges: Array<[number, number]> = [];
  for (const part of input.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > 65535 || a > b) return null;
    ranges.push([a, b]);
  }
  if (ranges.length === 0) return null;
  const out: string[] = [];
  for (const [start, end] of ranges) {
    const splits = [...exclude].filter((p) => p >= start && p <= end).sort((x, y) => x - y);
    if (splits.length === 0) {
      out.push(start === end ? String(start) : `${start}-${end}`);
      continue;
    }
    let cur = start;
    for (const ex of splits) {
      if (cur <= ex - 1) out.push(cur === ex - 1 ? String(cur) : `${cur}-${ex - 1}`);
      cur = ex + 1;
    }
    if (cur <= end) out.push(cur === end ? String(cur) : `${cur}-${end}`);
  }
  return out.length > 0 ? out.join(",") : null;
}

/** Formats `--fingerprint-geolocation=lat,lon,acc` if coordinates are valid. */
export function formatGeolocationFlag(geo: ProfilePrivacyControls["geolocation"]): string | null {
  if (!geo || typeof geo.lat !== "number" || typeof geo.lon !== "number") return null;
  if (!Number.isFinite(geo.lat) || !Number.isFinite(geo.lon)) return null;
  if (geo.lat < -90 || geo.lat > 90 || geo.lon < -180 || geo.lon > 180) return null;
  const acc = typeof geo.accuracy === "number" && Number.isFinite(geo.accuracy) && geo.accuracy > 0
    ? Math.min(100_000, Math.round(geo.accuracy))
    : 50;
  return `--fingerprint-geolocation=${geo.lat.toFixed(6)},${geo.lon.toFixed(6)},${acc}`;
}

export function normalizePrivacyControls(raw: unknown): ProfilePrivacyControls | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: ProfilePrivacyControls = {};
  if (typeof obj.doNotTrack === "boolean") out.doNotTrack = obj.doNotTrack;
  if (typeof obj.tlsCipherBlacklist === "string") {
    const clean = sanitizeTlsCipherBlacklist(obj.tlsCipherBlacklist);
    if (clean) out.tlsCipherBlacklist = clean;
  }
  if (obj.geolocationMode === "prompt" || obj.geolocationMode === "block" || obj.geolocationMode === "allow") {
    out.geolocationMode = obj.geolocationMode;
  }
  if (obj.geolocation && typeof obj.geolocation === "object" && !Array.isArray(obj.geolocation)) {
    const g = obj.geolocation as Record<string, unknown>;
    if (
      typeof g.lat === "number" && Number.isFinite(g.lat) && g.lat >= -90 && g.lat <= 90 &&
      typeof g.lon === "number" && Number.isFinite(g.lon) && g.lon >= -180 && g.lon <= 180
    ) {
      const acc = typeof g.accuracy === "number" && Number.isFinite(g.accuracy) && g.accuracy > 0 ? Math.round(g.accuracy) : undefined;
      out.geolocation = acc !== undefined ? { lat: g.lat, lon: g.lon, accuracy: acc } : { lat: g.lat, lon: g.lon };
    }
  }
  if (typeof obj.portScanProtection === "boolean") out.portScanProtection = obj.portScanProtection;
  if (typeof obj.closedLoopbackPorts === "string" && obj.closedLoopbackPorts.trim()) {
    const cleanPorts = sanitizeClosedLoopbackPorts(obj.closedLoopbackPorts);
    if (cleanPorts) out.closedLoopbackPorts = cleanPorts;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function deriveFingerprintFlags(
  profile: Profile,
  hostCores = availableParallelism(),
  opts?: { excludeLoopbackPorts?: number[] },
): string[] {
  const flags = [
    `--fingerprint=${profile.fingerprintSeed}`,
    `--fingerprint-screen-width=${profile.screenWidth}`,
    `--fingerprint-screen-height=${profile.screenHeight}`,
  ];
  // An explicit stored platform beats inferring one from the UA. This matters
  // because create.ts stores a BLANK ua on purpose (CloakBrowser derives a
  // coherent one from the seed), which previously meant no platform flag at
  // all — and a browser with no platform flag silently inherits the HOST os.
  // Move that profile to a differently-OS'd box and navigator.platform, the
  // UA-CH brand list and the font set all shift with nothing to explain it.
  const platform = profile.platformOs || platformFromUA(profile.ua);
  if (platform) flags.push(`--fingerprint-platform=${platform}`);
  // An imported account observing a normal browser upgrade is coherent. A
  // forced old version beside a newer kernel is not.
  // Match the browser clock to the proxy's geolocation (resolved at import).
  if (profile.timezone) flags.push(`--fingerprint-timezone=${profile.timezone}`);
  if (profile.locale) flags.push(`--fingerprint-locale=${profile.locale}`);
  // CloakBrowser's default ~500 MB storage quota is the classic incognito
  // signal, so Google treats the profile as private. Report a real-disk size.
  // The Chromium 155 runtime derives a real-disk quota from its own profile.
  if (!profile.chromiumRuntime) flags.push(`--fingerprint-storage-quota=${100_000 + (profile.fingerprintSeed % 400_000)}`);
  // Without this flag CloakBrowser reports 8 cores for every profile. Chromium 155 draws its own
  // count from the seed and refuses to start with more than this computer has, so a count set on a
  // bigger computer is capped here.
  if (profile.hardware) {
    const cores = profile.chromiumRuntime ? Math.min(profile.hardware.cores, hostCores) : profile.hardware.cores;
    flags.push(`--fingerprint-hardware-concurrency=${cores}`);
  }
  // Without this flag every Chromium 155 profile on one computer draws the same canvas
  // and WebGL image, so a site can link them. The noise comes from the profile seed,
  // so each profile keeps its own image on every launch.
  if (profile.chromiumRuntime) flags.push("--fingerprint-noise");
  // MlioNix Chromium 155 reports the host memory (e.g. 32GB) unless told otherwise.
  // Pin the stored hardware value so navigator.deviceMemory matches the persona on every computer.
  if (profile.chromiumRuntime && profile.hardware?.deviceMemory !== undefined) {
    // The kernel refuses a value above the host memory; clamp to the largest bucket this computer can honour.
    const hostMemoryGb = Math.floor(totalmem() / (1024 ** 3));
    const memory = [...DEVICE_MEMORY_BUCKETS].reverse().find((bucket) => bucket <= profile.hardware!.deviceMemory! && bucket <= hostMemoryGb);
    if (memory !== undefined) flags.push(`--fingerprint-device-memory=${memory}`);
  }
  const pc = profile.privacyControls;
  if (pc) {
    const ciphers = sanitizeTlsCipherBlacklist(pc.tlsCipherBlacklist);
    if (ciphers) flags.push(`--cipher-suite-blacklist=${ciphers}`);
    if (profile.chromiumRuntime && isChromium159OrNewer(profile.chromiumVersion)) {
      if (pc.geolocationMode !== "block") {
        const geoFlag = formatGeolocationFlag(pc.geolocation);
        if (geoFlag) flags.push(geoFlag);
      }
      if (pc.portScanProtection) {
        const closedPorts = sanitizeClosedLoopbackPorts(pc.closedLoopbackPorts, opts?.excludeLoopbackPorts ?? []);
        if (closedPorts) flags.push(`--mlionix-closed-loopback-ports=${closedPorts}`);
      }
    }
  }
  return flags;
}

/** Render a ProxySpec as a CloakBrowser `--proxy-server` value with inline creds. */
export function proxyServerFlag(profile: Profile): string | null {
  const p = profile.proxy;
  if (!p) return null;
  return `--proxy-server=${proxyUrl(p)}`;
}
