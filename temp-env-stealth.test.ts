import { describe, expect, test } from "bun:test";
import {
  TEMP_ENV_COUNTRY_LOCALE_MAP,
  areTimezonesEquivalent,
  buildAcceptLanguage,
  buildChromeUaOverridePayload,
  deriveTempEnvNoiseSeed,
  evaluateFontConsistency,
  resolveCountryLocale,
} from "./temp-env-stealth.ts";
import { evaluateReadOnlyProbe } from "./temp-env-manager.ts";

describe("temp-env-stealth (aligned with JamesZhaoY/jinghong)", () => {
  test("maps 88+ countries to valid BCP-47 locales", () => {
    expect(Object.keys(TEMP_ENV_COUNTRY_LOCALE_MAP).length).toBeGreaterThanOrEqual(85);
    expect(resolveCountryLocale("vn")).toBe("vi-VN");
    expect(resolveCountryLocale("JP")).toBe("ja-JP");
    expect(resolveCountryLocale("DE")).toBe("de-DE");
    expect(resolveCountryLocale("US")).toBe("en-US");
    expect(resolveCountryLocale("ZZ")).toBeUndefined();
  });

  test("normalizes Accept-Language header cleanly", () => {
    expect(buildAcceptLanguage("ja-JP")).toBe("ja-JP,ja,en-US,en");
    expect(buildAcceptLanguage("en-GB")).toBe("en-GB,en");
    expect(buildAcceptLanguage("fr")).toBe("fr,en-US,en");
  });

  test("treats V8/CLDR legacy timezone aliases as equivalent", () => {
    expect(areTimezonesEquivalent("Asia/Saigon", "Asia/Ho_Chi_Minh")).toBe(true);
    expect(areTimezonesEquivalent("Asia/Calcutta", "Asia/Kolkata")).toBe(true);
    expect(areTimezonesEquivalent("Europe/Kiev", "Europe/Kyiv")).toBe(true);
    expect(areTimezonesEquivalent("UTC", "Etc/UTC")).toBe(true);
    expect(areTimezonesEquivalent("Asia/Tokyo", "America/New_York")).toBe(false);
  });

  test("derives deterministic exit-IP-bound noise seeds", () => {
    const s1 = deriveTempEnvNoiseSeed("tenv_1", "1.2.3.4");
    const s2 = deriveTempEnvNoiseSeed("tenv_1", "1.2.3.4");
    const s3 = deriveTempEnvNoiseSeed("tenv_1", "5.6.7.8");
    expect(s1).toBe(s2);
    expect(s1).not.toBe(s3);
    expect(s1.length).toBe(16);
  });

  test("builds full Chrome UA override payload with Client Hints metadata", () => {
    const payload = buildChromeUaOverridePayload(
      "mac",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
      "ja-JP",
    ) as any;
    expect(payload.platform).toBe("MacIntel");
    expect(payload.acceptLanguage).toBe("ja-JP,ja,en-US,en");
    expect(payload.userAgentMetadata.platform).toBe("macOS");
    expect(payload.userAgentMetadata.architecture).toBe("arm");
    expect(payload.userAgentMetadata.bitness).toBe("64");
  });

  test("flags cross-OS signature fonts in font whitelist check", () => {
    const winOk = evaluateFontConsistency("win", ["Segoe UI", "Calibri", "Arial"]);
    expect(winOk.matched).toBe(true);
    expect(winOk.crossOsFonts).toEqual([]);

    const macLeak = evaluateFontConsistency("mac", ["Helvetica Neue", "Segoe UI", "Microsoft YaHei"]);
    expect(macLeak.matched).toBe(false);
    expect(macLeak.crossOsFonts).toEqual(["Segoe UI", "Microsoft YaHei"]);
  });

  test("evaluateReadOnlyProbe checks languages, timezone aliases, Client Hints, WebGL2, fonts, and IPv6 WebRTC", () => {
    const baseFp = {
      os: "win" as const,
      engine: "chromium" as const,
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36",
      resolution: "1920*1080",
      cpuCores: 8,
      webglVendor: "Google Inc. (NVIDIA)",
      webglRenderer: "ANGLE",
      noiseSeed: "0123456789abcdef",
    };

    const ok = evaluateReadOnlyProbe(
      {
        language: "vi-VN",
        languages: ["vi-VN", "vi", "en-US"],
        timezone: "Asia/Saigon",
        screenWidth: 1920,
        screenHeight: 1080,
        outerWidth: 1440,
        outerHeight: 900,
        innerWidth: 1420,
        innerHeight: 820,
        hardwareConcurrency: 8,
        webglAvailable: true,
        webgl2Available: true,
        webglVendor: "Google Inc. (NVIDIA)",
        webglRenderer: "ANGLE (NVIDIA)",
        platform: "Win32",
        uaDataPlatform: "Windows",
        uaDataArchitecture: "x86",
        uaDataBitness: "64",
        detectedFonts: ["Segoe UI", "Calibri"],
        webrtcPrivateIps: [],
      },
      { locale: "vi-VN", timezone: "Asia/Ho_Chi_Minh", fingerprint: baseFp, hasProxy: true },
    );
    expect(ok.status).toBe("aligned");
    expect(ok.mismatchedFields).toEqual([]);

    const bad = evaluateReadOnlyProbe(
      {
        language: "vi-VN",
        languages: ["zh-CN", "zh"],
        timezone: "Asia/Ho_Chi_Minh",
        screenWidth: 1920,
        screenHeight: 1080,
        outerWidth: 1440,
        outerHeight: 900,
        innerWidth: 1420,
        innerHeight: 820,
        hardwareConcurrency: 8,
        platform: "Win32",
        uaDataPlatform: "macOS",
        detectedFonts: ["PingFang SC"],
        webrtcPrivateIps: ["fe80::1234:abcd"],
      },
      { locale: "vi-VN", timezone: "Asia/Ho_Chi_Minh", fingerprint: baseFp, hasProxy: true },
    );
    expect(bad.status).toBe("partial");
    expect(bad.mismatchedFields).toContain("locale");
    expect(bad.mismatchedFields).toContain("uaConsistency");
    expect(bad.mismatchedFields).toContain("fonts");
    expect(bad.mismatchedFields).toContain("webrtcLeak");
  });
});
