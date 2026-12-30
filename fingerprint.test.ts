import { test, expect } from "bun:test";
import {
  deterministicSeed,
  parseResolution,
  platformFromUA,
  chromeMajorFromUA,
  deriveFingerprintFlags,
  proxyServerFlag,
  isMobileUserAgent,
  convertMobilePersonaToDesktop,
  hostPlatformOs,
  classifyGpuTier,
  shortGpuLabel,
  coherentHardwareForGpu,
  normalizeProfileHardware,
  editedProfileHardware,
} from "./fingerprint.ts";
import type { Profile } from "./types.ts";

const UA_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const UA_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "k1d0cd11",
    accId: "1",
    name: "n",
    group: "g",
    username: "",
    password: "",
    twofa: "",
    proxy: { type: "http", host: "1.2.3.4", port: "8080", user: "u", pass: "p@ss word" },
    ua: UA_WIN,
    timezone: "",
    screenWidth: 1680,
    screenHeight: 1050,
    fingerprintSeed: deterministicSeed("k1d0cd11"),
    cookies: [],
    seeded: false,
    ...overrides,
  };
}

test("deterministicSeed is stable and non-zero for the same id", () => {
  const a = deterministicSeed("k1d0cd11");
  const b = deterministicSeed("k1d0cd11");
  expect(a).toBe(b);
  expect(a).toBeGreaterThan(0);
});

test("deterministicSeed differs across ids", () => {
  expect(deterministicSeed("k1d0cd11")).not.toBe(deterministicSeed("k1d0ccwr"));
});

test("parseResolution handles * and x and defaults", () => {
  expect(parseResolution("1680*1050")).toEqual({ width: 1680, height: 1050 });
  expect(parseResolution("1920x1080")).toEqual({ width: 1920, height: 1080 });
  expect(parseResolution("garbage")).toEqual({ width: 1920, height: 1080 });
  expect(parseResolution("")).toEqual({ width: 1920, height: 1080 });
});

test("platform + chrome version inferred from UA", () => {
  expect(platformFromUA(UA_WIN)).toBe("windows");
  expect(platformFromUA(UA_MAC)).toBe("macos");
  expect(platformFromUA("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  expect(platformFromUA("")).toBeNull();
  expect(platformFromUA("Mozilla/5.0 (Linux; Android 14; Mobile)")).toBeNull();
  expect(chromeMajorFromUA(UA_WIN)).toBe("143");
  expect(chromeMajorFromUA("no chrome here")).toBeNull();
});

test("mobile user agents are identified without classifying desktop Linux", () => {
  expect(isMobileUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/146.0 Mobile Safari/537.36")).toBe(true);
  expect(isMobileUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148")).toBe(true);
  expect(isMobileUserAgent("Mozilla/5.0 (X11; Linux x86_64) Chrome/146.0.0.0 Safari/537.36")).toBe(false);
});

test("Android conversion preserves account identity and maps the old effective persona to Windows desktop", () => {
  const original = profile({
    ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/146.0.0.0 Mobile Safari/537.36",
    timezone: "America/New_York",
    screenWidth: 412,
    screenHeight: 915,
    cookies: [{ name: "auth_token", value: "secret", domain: ".x.com", path: "/" }],
    extensions: ["ext-one"],
    tags: ["warm"],
    seeded: true,
  });

  const conversion = convertMobilePersonaToDesktop(original);
  expect(conversion.platform).toBe("windows");
  expect(conversion.screenChanged).toBe(true);
  expect(conversion.profile.ua).toContain("Windows NT 10.0");
  expect(conversion.profile.ua).toContain("Chrome/146.0.0.0");
  expect(isMobileUserAgent(conversion.profile.ua)).toBe(false);
  expect(conversion.profile.screenWidth).toBeGreaterThanOrEqual(1024);
  expect(conversion.profile.screenWidth).toBeGreaterThanOrEqual(conversion.profile.screenHeight);
  for (const key of ["id", "fingerprintSeed", "proxy", "timezone", "cookies", "extensions", "tags", "seeded"] as const) {
    expect(conversion.profile[key]).toEqual(original[key]);
  }
  // The helper returns a replacement; a failed save cannot partially mutate the source.
  expect(original.screenWidth).toBe(412);
  expect(isMobileUserAgent(original.ua)).toBe(true);
});

test("iPhone conversion maps to macOS and preserves an already plausible desktop screen", () => {
  const conversion = convertMobilePersonaToDesktop(profile({
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    screenWidth: 1440,
    screenHeight: 900,
  }));
  expect(conversion.platform).toBe("macos");
  expect(conversion.screenChanged).toBe(false);
  expect(conversion.profile.ua).toContain("Macintosh");
  expect([conversion.profile.screenWidth, conversion.profile.screenHeight]).toEqual([1440, 900]);
});

test("desktop profiles cannot be accidentally converted through the mobile migration helper", () => {
  expect(() => convertMobilePersonaToDesktop(profile())).toThrow("does not have a mobile persona");
});

test("deriveFingerprintFlags is deterministic and uses stored identity", () => {
  const p = profile();
  const a = deriveFingerprintFlags(p);
  const b = deriveFingerprintFlags(p);
  expect(a).toEqual(b); // no per-call mutation
  expect(a).toContain(`--fingerprint=${p.fingerprintSeed}`);
  expect(a).toContain("--fingerprint-platform=windows");
  expect(a).toContain("--fingerprint-screen-width=1680");
  expect(a).toContain("--fingerprint-screen-height=1050");
  expect(a.some((flag) => flag.startsWith("--fingerprint-brand-version="))).toBe(false);
  const quota = Number(a.find((flag) => flag.startsWith("--fingerprint-storage-quota="))?.split("=")[1]);
  expect(quota).toBeGreaterThanOrEqual(100_000); // MB; far above the incognito-sized default
});

test("deriveFingerprintFlags does NOT force --user-agent (UA/UA-CH stay consistent)", () => {
  const flags = deriveFingerprintFlags(profile());
  expect(flags.some((f) => f.startsWith("--user-agent"))).toBe(false);
});

test("a generated profile with no imported UA does not force a Windows platform", () => {
  const flags = deriveFingerprintFlags(profile({ ua: "" }));
  expect(flags.some((flag) => flag.startsWith("--fingerprint-platform="))).toBe(false);
});

test("imported profiles keep their platform but use CloakBrowser's native version", () => {
  const flags = deriveFingerprintFlags(profile({ tags: ["imported"], ua: UA_MAC }));
  expect(flags).toContain("--fingerprint-platform=macos");
  expect(flags.some((flag) => flag.startsWith("--fingerprint-brand-version="))).toBe(false);
});

test("deriveFingerprintFlags passes --fingerprint-timezone only when resolved", () => {
  expect(deriveFingerprintFlags(profile({ timezone: "America/New_York" }))).toContain("--fingerprint-timezone=America/New_York");
  // No timezone resolved → omit the flag (CloakBrowser falls back to default).
  expect(deriveFingerprintFlags(profile({ timezone: "" })).some((f) => f.startsWith("--fingerprint-timezone"))).toBe(false);
});

test("proxyServerFlag url-encodes credentials and respects scheme", () => {
  expect(proxyServerFlag(profile())).toBe("--proxy-server=http://u:p%40ss%20word@1.2.3.4:8080");
  expect(proxyServerFlag(profile({ proxy: null }))).toBeNull();
  expect(proxyServerFlag(profile({ proxy: { type: "socks5", host: "h", port: "1", user: "", pass: "" } }))).toBe(
    "--proxy-server=socks5://h:1",
  );
  expect(proxyServerFlag(profile({ proxy: { type: "socks5", host: "h", port: "1", user: "u", pass: "p@ss" } }))).toBe(
    "--proxy-server=socks5://u:p%40ss@h:1",
  );
});

// --- full-fidelity identity: an explicit desktop platform ---

test("an explicit platformOs drives the platform flag", () => {
  const flags = deriveFingerprintFlags(profile({ platformOs: "macos", ua: "" }));
  expect(flags).toContain("--fingerprint-platform=macos");
});

test("platformOs wins over a UA that says otherwise", () => {
  const flags = deriveFingerprintFlags(profile({ platformOs: "macos", ua: UA_WIN }));
  expect(flags).toContain("--fingerprint-platform=macos");
  expect(flags).not.toContain("--fingerprint-platform=windows");
});

test("without platformOs the UA still decides, as before", () => {
  const flags = deriveFingerprintFlags(profile({ ua: UA_WIN }));
  expect(flags).toContain("--fingerprint-platform=windows");
});

test("with neither, no platform flag is emitted", () => {
  const flags = deriveFingerprintFlags(profile({ ua: "" }));
  expect(flags.some((f) => f.startsWith("--fingerprint-platform="))).toBe(false);
});

test("hostPlatformOs reports one of the three CloakBrowser understands", () => {
  expect(["windows", "macos", "linux"]).toContain(hostPlatformOs());
});

test("P2 privacyControls emit TLS ciphers, 159+ geolocation, and port-scan protection excluding own ports", () => {
  const flags159 = deriveFingerprintFlags(
    profile({
      chromiumRuntime: "mlionix",
      chromiumVersion: "159.0.8154.34-mlionix.1",
      privacyControls: {
        doNotTrack: true,
        tlsCipherBlacklist: "0x0001, 0x0002",
        geolocationMode: "allow",
        geolocation: { lat: 35.6762, lon: 139.6503, accuracy: 40 },
        portScanProtection: true,
        closedLoopbackPorts: "22,9330-9335,3389",
      },
    }),
    8,
    { excludeLoopbackPorts: [9333] },
  );
  expect(flags159).toContain("--cipher-suite-blacklist=0x0001,0x0002");
  expect(flags159).toContain("--fingerprint-geolocation=35.676200,139.650300,40");
  expect(flags159).toContain("--mlionix-closed-loopback-ports=22,9330-9332,9334-9335,3389");

  // Chromium 155 must NOT receive 159-only geolocation or closed-loopback-ports flags
  const flags155 = deriveFingerprintFlags(
    profile({
      chromiumRuntime: "mlionix",
      chromiumVersion: "155.0.8059.85-mlionix.5",
      privacyControls: {
        tlsCipherBlacklist: "0x0001",
        geolocationMode: "allow",
        geolocation: { lat: 35.6762, lon: 139.6503 },
        portScanProtection: true,
      },
    }),
  );
  expect(flags155).toContain("--cipher-suite-blacklist=0x0001");
  expect(flags155.some((f) => f.startsWith("--fingerprint-geolocation="))).toBe(false);
  expect(flags155.some((f) => f.startsWith("--mlionix-closed-loopback-ports="))).toBe(false);
});

test("GPU helpers classify tiers, shorten labels, pair realistic CPU/RAM, and preserve GPU lock", () => {
  expect(classifyGpuTier("ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("entry");
  expect(classifyGpuTier("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002486) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("mid");
  expect(classifyGpuTier("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 SUPER (0x00002783) Direct3D11 vs_5_0 ps_5_0, D3D11)")).toBe("high");

  expect(shortGpuLabel("ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002486) Direct3D11 vs_5_0 ps_5_0, D3D11)"))
    .toBe("NVIDIA GeForce RTX 3060 Ti");

  const entryHw = coherentHardwareForGpu(
    { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)" },
    42,
    16,
    32,
  );
  expect([4, 6, 8]).toContain(entryHw.cores);
  expect([8, 16]).toContain(entryHw.deviceMemory!);
  expect(entryHw.gpuVendor).toBe("Google Inc. (Intel)");

  const highHw = coherentHardwareForGpu(
    { vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 (0x00002704) Direct3D11 vs_5_0 ps_5_0, D3D11)" },
    42,
    16,
    32,
  );
  expect(highHw.cores).toBeLessThanOrEqual(16);
  expect([16, 32]).toContain(highHw.deviceMemory!);

  expect(normalizeProfileHardware(entryHw)).toEqual(entryHw);
  expect(() => normalizeProfileHardware({ cores: 8, gpuVendor: "Google Inc. (NVIDIA)" })).toThrow();

  const updated = editedProfileHardware(profile({ hardware: entryHw }), 8);
  expect(updated).toEqual({ ...entryHw, cores: 8 });
});
