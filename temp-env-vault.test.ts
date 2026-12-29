import { describe, expect, test } from "bun:test";
import {
  decodeBase32,
  extractVaultHandles,
  formatVaultHandle,
  generateTotpCode,
  parseTotpPayload,
  redactVaultValues,
} from "./temp-env-vault.ts";

// Official RFC 6238 Appendix B test secrets:
// SHA1:   "12345678901234567890" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
// SHA256: "12345678901234567890123456789012" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA
const RFC_SHA1_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const RFC_SHA256_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";

describe("temp-env-vault", () => {
  test("RFC 6238 official SHA1 & SHA256 test vectors", () => {
    const sha1Cfg = parseTotpPayload(RFC_SHA1_BASE32);
    expect(sha1Cfg.algorithm).toBe("SHA1");
    expect(sha1Cfg.digits).toBe(6);
    expect(sha1Cfg.period).toBe(30);

    // At T=59s (59000ms), SHA1 8-digit vector is 94287082 -> last 6 digits 287082
    expect(generateTotpCode(sha1Cfg, 59_000).code).toBe("287082");
    expect(generateTotpCode(sha1Cfg, 1_111_111_109_000).code).toBe("081804");
    expect(generateTotpCode(sha1Cfg, 1_234_567_890_000).code).toBe("005924");

    const sha1_8 = { ...sha1Cfg, digits: 8 as const };
    expect(generateTotpCode(sha1_8, 59_000).code).toBe("94287082");
    expect(generateTotpCode(sha1_8, 1_111_111_109_000).code).toBe("07081804");

    const sha256Cfg = parseTotpPayload(
      `otpauth://totp/MlioNix:alice@example.com?secret=${RFC_SHA256_BASE32}&algorithm=SHA256&digits=8&period=30`,
    );
    expect(sha256Cfg.issuer).toBe("MlioNix");
    expect(sha256Cfg.account).toBe("alice@example.com");
    expect(sha256Cfg.algorithm).toBe("SHA256");
    expect(sha256Cfg.digits).toBe(8);
    expect(generateTotpCode(sha256Cfg, 59_000).code).toBe("46119246");
    expect(generateTotpCode(sha256Cfg, 1_111_111_109_000).code).toBe("68084774");
  });

  test("rejects invalid Base32 and malformed otpauth URIs", () => {
    expect(() => decodeBase32("SHORT")).toThrow();
    expect(() => decodeBase32("INVALID189!@#$%^&*")).toThrow();
    expect(() => parseTotpPayload("otpauth://hotp/Test?secret=GEZDGNBVGY3TQOJQ")).toThrow();
    expect(() => parseTotpPayload("otpauth://totp/Test?secret=GEZDGNBVGY3TQOJQ&digits=7")).toThrow();
    expect(() => parseTotpPayload("otpauth://totp/Test?secret=GEZDGNBVGY3TQOJQ&period=5")).toThrow();
  });

  test("handle formatting, extraction, and outbound redaction", () => {
    const h1 = formatVaultHandle("sec_abc123");
    const h2 = formatVaultHandle("sec_def456");
    expect(h1).toBe("{{vault:sec_abc123}}");
    expect(extractVaultHandles(`user=${h1}&otp=${h2}&again=${h1}`)).toEqual(["sec_abc123", "sec_def456"]);

    const secret = "s3cr3t/Pass+Word!";
    const encoded = encodeURIComponent(secret);
    const b64 = Buffer.from(secret, "utf8").toString("base64");
    const redacted = redactVaultValues(
      `raw=${secret} enc=${encoded} b64=${b64} short=abc`,
      [secret, "abc"],
    );
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain(encoded);
    expect(redacted).not.toContain(b64);
    expect(redacted).toContain("short=abc");
    expect(redacted.split("[REDACTED:VAULT]").length - 1).toBe(3);
  });
});
