import { createHmac } from "node:crypto";

export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";

export interface ParsedTotpConfig {
  secretBytes: Buffer;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
  issuer?: string;
  account?: string;
}

export interface GeneratedTotpCode {
  code: string;
  remainingSeconds: number;
  period: number;
  validUntil: number;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32_ALPHABET.length; i++) {
  BASE32_LOOKUP[BASE32_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Strict RFC 4648 Base32 decoder.
 * Strips whitespace, hyphens, and trailing `=` padding, validates alphabet, and enforces minimum entropy.
 */
export function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, "").replace(/=+$/, "");
  if (!cleaned) {
    throw new Error("TOTP Base32 secret cannot be empty");
  }
  if (cleaned.length < 16) {
    throw new Error("TOTP Base32 secret is too short (minimum 16 characters / 10 bytes)");
  }

  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    const digit = code < 128 ? BASE32_LOOKUP[code]! : -1;
    if (digit < 0) {
      throw new Error(`Invalid Base32 character in TOTP secret at position ${i + 1}`);
    }
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (out.length < 10) {
    throw new Error("TOTP secret must decode to at least 10 bytes");
  }
  return Buffer.from(out);
}

/**
 * Parse a TOTP payload from either:
 * - An `otpauth://totp/...` URI
 * - A raw Base32 secret string
 */
export function parseTotpPayload(raw: string): ParsedTotpConfig {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("TOTP secret payload cannot be empty");
  }

  if (/^otpauth:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error("Invalid otpauth URI format");
    }
    if (url.hostname.toLowerCase() !== "totp") {
      throw new Error("Only otpauth://totp/ URIs are supported");
    }
    const secret = url.searchParams.get("secret")?.trim() ?? "";
    const secretBytes = decodeBase32(secret);

    const algoRaw = (url.searchParams.get("algorithm") ?? "SHA1").trim().toUpperCase();
    const algorithm: TotpAlgorithm =
      algoRaw === "SHA256" ? "SHA256" : algoRaw === "SHA512" ? "SHA512" : algoRaw === "SHA1" ? "SHA1" : (() => {
        throw new Error(`Unsupported TOTP algorithm: ${algoRaw}`);
      })();

    const digitsRaw = url.searchParams.get("digits")?.trim();
    const digitsNum = digitsRaw ? Number(digitsRaw) : 6;
    if (digitsNum !== 6 && digitsNum !== 8) {
      throw new Error("TOTP digits must be 6 or 8");
    }
    const digits: 6 | 8 = digitsNum;

    const periodRaw = url.searchParams.get("period")?.trim();
    const periodNum = periodRaw ? Number(periodRaw) : 30;
    if (!Number.isFinite(periodNum) || !Number.isInteger(periodNum) || periodNum < 15 || periodNum > 120) {
      throw new Error("TOTP period must be an integer between 15 and 120 seconds");
    }

    const rawLabel = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    let issuer = url.searchParams.get("issuer")?.trim() || undefined;
    let account: string | undefined;
    if (rawLabel.includes(":")) {
      const idx = rawLabel.indexOf(":");
      const labelIssuer = rawLabel.slice(0, idx).trim();
      const labelAccount = rawLabel.slice(idx + 1).trim();
      if (!issuer && labelIssuer) issuer = labelIssuer;
      if (labelAccount) account = labelAccount;
    } else if (rawLabel.trim()) {
      account = rawLabel.trim();
    }

    return {
      secretBytes,
      algorithm,
      digits,
      period: periodNum,
      ...(issuer ? { issuer } : {}),
      ...(account ? { account } : {}),
    };
  }

  return {
    secretBytes: decodeBase32(trimmed),
    algorithm: "SHA1",
    digits: 6,
    period: 30,
  };
}

/**
 * Pure RFC 6238 HMAC-based TOTP generator using node:crypto.
 */
export function generateTotpCode(cfg: ParsedTotpConfig, nowMs = Date.now()): GeneratedTotpCode {
  const period = cfg.period || 30;
  const epochSec = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSec / period);
  const remainingSeconds = period - (epochSec % period);
  const validUntil = (counter + 1) * period * 1000;

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const hashAlgo = cfg.algorithm === "SHA256" ? "sha256" : cfg.algorithm === "SHA512" ? "sha512" : "sha1";
  const digest = createHmac(hashAlgo, cfg.secretBytes).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  const mod = 10 ** cfg.digits;
  const code = String(binary % mod).padStart(cfg.digits, "0");

  return {
    code,
    remainingSeconds,
    period,
    validUntil,
  };
}

export function formatVaultHandle(secretId: string): string {
  return `{{vault:${secretId}}}`;
}

const VAULT_HANDLE_RE = /\{\{vault:(sec_[a-zA-Z0-9_-]+)\}\}/g;

export function extractVaultHandles(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  VAULT_HANDLE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VAULT_HANDLE_RE.exec(text)) !== null) {
    const id = match[1]!;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Masks any occurrence of raw secret values (plus URL-encoded and base64 forms)
 * with `[REDACTED:VAULT]`. Only values with trimmed length >= 4 are masked.
 */
export function redactVaultValues(text: string, rawValues: Iterable<string>): string {
  if (!text) return text;
  const needles = new Set<string>();
  for (const val of rawValues) {
    const trimmed = val.trim();
    if (trimmed.length < 4) continue;
    needles.add(trimmed);
    try {
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed && encoded.length >= 4) needles.add(encoded);
    } catch {}
    try {
      const b64 = Buffer.from(trimmed, "utf8").toString("base64");
      if (b64.length >= 4) needles.add(b64);
    } catch {}
  }
  if (needles.size === 0) return text;
  const sorted = [...needles].sort((a, b) => b.length - a.length);
  let out = text;
  for (const needle of sorted) {
    if (out.includes(needle)) {
      out = out.split(needle).join("[REDACTED:VAULT]");
    }
  }
  return out;
}
