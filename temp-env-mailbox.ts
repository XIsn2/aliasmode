import { randomBytes, randomUUID } from "node:crypto";
import * as net from "node:net";
import * as tls from "node:tls";
import type { ProfileStore } from "./store.ts";

export type TempMailboxEngine = "cloudflare" | "imap" | "ms_graph";

export interface TempMailboxAccount {
  id: string;
  label: string;
  engine: TempMailboxEngine;
  domain?: string;
  address?: string;
  // Cloudflare Worker Mail API
  apiBaseUrl?: string;
  apiToken?: string;
  // IMAP (incl. iCloud Hide My Email / Gmail App Password / generic)
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  username?: string;
  password?: string;
  // Microsoft Graph (OAuth2 / Bearer)
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  refreshToken?: string;
  accessToken?: string;
  // Meta
  enabled: boolean;
  lastTestedAt: number;
  lastStatus: "unknown" | "ok" | "error";
  lastError: string;
  createdAt: number;
}

export interface TempMailboxAccountView {
  id: string;
  label: string;
  engine: TempMailboxEngine;
  domain?: string;
  address?: string;
  apiBaseUrl?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  username?: string;
  clientId?: string;
  tenantId?: string;
  hasSecret: boolean;
  enabled: boolean;
  lastTestedAt: number;
  lastStatus: "unknown" | "ok" | "error";
  lastError: string;
  createdAt: number;
}

export interface TempMailboxAlias {
  id: string;
  accountId: string;
  address: string;
  label: string;
  note: string;
  usedSites: string[];
  createdAt: number;
  lastCheckedAt: number;
}

export interface TempMailboxMessage {
  id: string;
  accountId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  timestamp: number;
  textPreview: string;
  textBody: string;
  verificationCodes: string[];
  verificationLinks: string[];
}

export interface ImapRawMessage {
  uid: string;
  raw: string;
  internalDate?: string;
}

export interface ImapFetchOptions {
  host: string;
  port: number;
  tls?: boolean;
  user: string;
  password: string;
  limit?: number;
  timeoutMs?: number;
}

const PREF_ACCOUNTS = "tempEnvMailboxAccounts";
const PREF_ALIASES = "tempEnvMailboxAliases";

function parseJsonPref<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeSiteTag(raw: string): string {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`;
    const u = new URL(candidate);
    return u.hostname.replace(/^www\./, "").replace(/\.+$/, "");
  } catch {
    return s
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
      .replace(/^www\./, "")
      .replace(/[/?#].*$/, "")
      .replace(/:\d+$/, "")
      .replace(/\.+$/, "");
  }
}

function decodeBytes(bytes: Uint8Array, charset?: string): string {
  const norm = (charset ?? "utf-8").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  try {
    return new TextDecoder(norm || "utf-8", { fatal: false }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
      return Buffer.from(bytes).toString("utf8");
    }
  }
}

export function decodeQuotedPrintable(input: string, charset?: string): string {
  const unfolded = String(input ?? "").replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i]!;
    if (ch === "=" && i + 2 < unfolded.length && /^[0-9a-fA-F]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = unfolded.charCodeAt(i);
      if (code < 128) {
        bytes.push(code);
      } else {
        const enc = Buffer.from(ch, "utf8");
        for (const b of enc) bytes.push(b);
      }
    }
  }
  return decodeBytes(new Uint8Array(bytes), charset);
}

export function decodeMimeWord(input: string): string {
  const raw = String(input ?? "");
  // Collapse whitespace between adjacent RFC 2047 encoded words per RFC 2047 §6.2.
  const collapsed = raw.replace(/(\?=)\s+(=\?)/g, "$1$2");
  return collapsed.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, charset: string, enc: string, payload: string) => {
    const mode = enc.toUpperCase();
    if (mode === "B") {
      try {
        const buf = Buffer.from(payload, "base64");
        return decodeBytes(new Uint8Array(buf), charset);
      } catch {
        return payload;
      }
    }
    if (mode === "Q") {
      return decodeQuotedPrintable(payload.replace(/_/g, " "), charset);
    }
    return payload;
  });
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, d: string) => {
      const code = parseInt(d, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

export function stripHtmlToText(html: string): string {
  if (!html) return "";
  let out = String(html);
  // Preserve href URLs before stripping tags so anchor-only verify links stay extractable.
  out = out.replace(/<script\b[\s\S]*?<\/script>/gi, " ");
  out = out.replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  out = out.replace(/<!--[\s\S]*?-->/g, " ");
  out = out.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const cleanInner = inner.replace(/<[^>]+>/g, " ").trim();
    return `${cleanInner} ${href} `;
  });
  out = out.replace(/<\s*(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, "\n");
  out = out.replace(/<[^>]+>/g, " ");
  out = decodeHtmlEntities(out);
  return out.replace(/[ \t\r\f\v]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

const VERIFY_LINK_EXCLUDED_EXT_RE = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|js|woff2?|ttf|otf|eot)(?:[?#]|$)/i;
const VERIFY_LINK_EXCLUDED_WORD_RE = /(?:unsubscribe|opt[-_]?out|manage[-_]?preferences|email[-_]?preferences|privacy[-_]?policy|terms[-_]?of[-_]?service)/i;
const VERIFY_LINK_PRIORITY_RE = /(?:verify|verification|confirm|activate|activation|magic[-_]?link|signin|sign-in|login|auth|token=|code=|validate|reset[-_]?password|callback|one-time|accept)/i;

const OTP_BEFORE_RE =
  /(?:验证码|校验码|动态码|安全码|确认码|一次性密码|登录码|注册码|verification\s*code|verify\s*code|security\s*code|login\s*code|sign[- ]?in\s*code|one[- ]?time\s*(?:password|code|pin)|passcode|auth(?:entication)?\s*code|\botp\b|\bpin\b|\bcode\b)[^0-9A-Za-z]{0,16}(?:is|为|是|:|：)?\s*([0-9]{4,8})(?![0-9A-Za-z])/gi;

const OTP_AFTER_RE =
  /(?<![0-9A-Za-z#$€£￥])([0-9]{4,8})\s+(?:is\s+your\s+(?:verification|verify|security|login|one[- ]?time|sign[- ]?in)\s*(?:code|pin|otp|password)|为您的(?:验证码|校验码|动态码|安全码|登录码)|是您的(?:验证码|校验码|动态码|安全码|登录码)|(?:验证码|校验码))/gi;

function isLikelyFalsePositiveCode(code: string, fullText: string, index: number, explicitContext: boolean): boolean {
  if (!/^\d{4,8}$/.test(code)) return true;
  const before = fullText.slice(Math.max(0, index - 4), index);
  const after = fullText.slice(index + code.length, index + code.length + 6);
  // Reject hex colors, currency values, CSS units, dates.
  if (/#$/.test(before) || /[$€£￥¥]$/.test(before)) return true;
  if (/^\s*(?:px|em|rem|vh|vw|%|ms|kb|mb|gb|tb|pt|deg|年|月|日|元|美元)\b/i.test(after)) return true;
  // Reject 4-digit calendar years unless explicitly labeled as OTP/verification code with >=5 chars or unambiguous keyword.
  if (code.length === 4) {
    const n = parseInt(code, 10);
    if (n >= 2020 && n <= 2039) {
      if (!explicitContext) return true;
      if (/(?:©|copyright|版权|\bjan|\bfeb|\bmar|\bapr|\bmay|\bjun|\bjul|\baug|\bsep|\boct|\bnov|\bdec)/i.test(fullText.slice(Math.max(0, index - 16), index))) {
        return true;
      }
    }
  }
  return false;
}

export function extractVerificationArtifacts(
  subject: string,
  textBody: string,
  htmlBody?: string,
): { codes: string[]; links: string[] } {
  const htmlText = htmlBody ? stripHtmlToText(htmlBody) : "";
  const combined = [subject, textBody, htmlText].filter(Boolean).join("\n");
  const codeSet = new Set<string>();

  for (const re of [OTP_BEFORE_RE, OTP_AFTER_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(combined)) !== null) {
      const code = m[1]!;
      const matchPos = m.index + m[0].indexOf(code);
      if (!isLikelyFalsePositiveCode(code, combined, matchPos, true)) {
        codeSet.add(code);
      }
    }
  }

  // Fallback for Chinese/English subjects containing "code/验证码" with a standalone 6-digit code
  if (codeSet.size === 0 && /(?:验证码|校验码|动态码|verification|verify|otp|code|login|confirm)/i.test(subject)) {
    const subjFallback = /\b(\d{6})\b/g;
    let m: RegExpExecArray | null;
    while ((m = subjFallback.exec(subject)) !== null) {
      const code = m[1]!;
      if (!isLikelyFalsePositiveCode(code, subject, m.index, false)) {
        codeSet.add(code);
      }
    }
  }

  const rawUrls: string[] = [];
  if (htmlBody) {
    const hrefRe = /href\s*=\s*["'](https?:\/\/[^"'\s>]+)["']/gi;
    let hm: RegExpExecArray | null;
    while ((hm = hrefRe.exec(htmlBody)) !== null) {
      rawUrls.push(decodeHtmlEntities(hm[1]!));
    }
  }
  const urlRe = /https?:\/\/[^\s<>"')\]}]+/gi;
  let um: RegExpExecArray | null;
  while ((um = urlRe.exec(combined)) !== null) {
    rawUrls.push(decodeHtmlEntities(um[0]!).replace(/[.,;:!?。，；：！？]+$/, ""));
  }

  const seenUrls = new Set<string>();
  const prioritized: string[] = [];
  const secondary: string[] = [];
  for (const candidate of rawUrls) {
    if (!candidate || /^mailto:/i.test(candidate)) continue;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    } catch {
      continue;
    }
    const clean = parsed.toString();
    if (seenUrls.has(clean)) continue;
    seenUrls.add(clean);
    if (VERIFY_LINK_EXCLUDED_EXT_RE.test(parsed.pathname + parsed.search)) continue;
    if (VERIFY_LINK_EXCLUDED_WORD_RE.test(clean)) continue;
    if (VERIFY_LINK_PRIORITY_RE.test(clean)) {
      prioritized.push(clean);
    } else {
      secondary.push(clean);
    }
  }

  const links = prioritized.length > 0 ? [...prioritized, ...secondary.slice(0, 3)] : secondary.slice(0, 5);
  return {
    codes: Array.from(codeSet).slice(0, 5),
    links: links.slice(0, 8),
  };
}

function parseHeaders(headerBlock: string): Record<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const out: Record<string, string> = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    out[key] = val;
  }
  return out;
}

function extractCharset(contentType?: string): string | undefined {
  if (!contentType) return undefined;
  const m = contentType.match(/charset\s*=\s*"?([^";\s]+)"?/i);
  return m?.[1];
}

function extractBoundary(contentType?: string): string | undefined {
  if (!contentType) return undefined;
  const m = contentType.match(/boundary\s*=\s*"?([^";]+)"?/i);
  return m?.[1]?.trim();
}

function decodeMimePartBody(body: string, cte?: string, charset?: string): string {
  const enc = (cte ?? "").trim().toLowerCase();
  if (enc === "base64") {
    try {
      const cleaned = body.replace(/\s+/g, "");
      return decodeBytes(new Uint8Array(Buffer.from(cleaned, "base64")), charset);
    } catch {
      return body;
    }
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintable(body, charset);
  }
  return body;
}

function parseMimeEntity(raw: string): { headers: Record<string, string>; textBody: string; htmlBody: string } {
  const sepIdx = raw.search(/\r?\n\r?\n/);
  if (sepIdx < 0) {
    return { headers: parseHeaders(raw), textBody: "", htmlBody: "" };
  }
  const sepLen = raw[sepIdx] === "\r" ? 4 : 2;
  const headers = parseHeaders(raw.slice(0, sepIdx));
  const body = raw.slice(sepIdx + sepLen);
  const ct = headers["content-type"] ?? "text/plain; charset=utf-8";
  const cte = headers["content-transfer-encoding"];
  const boundary = extractBoundary(ct);

  if (boundary && /multipart\//i.test(ct)) {
    const delimiter = `--${boundary}`;
    const chunks = body.split(delimiter);
    let textBody = "";
    let htmlBody = "";
    for (let i = 1; i < chunks.length; i++) {
      const part = chunks[i]!;
      if (part.startsWith("--")) break;
      const trimmed = part.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (!trimmed) continue;
      const sub = parseMimeEntity(trimmed);
      if (sub.textBody && !textBody) textBody = sub.textBody;
      if (sub.htmlBody && !htmlBody) htmlBody = sub.htmlBody;
    }
    return { headers, textBody, htmlBody };
  }

  const decoded = decodeMimePartBody(body, cte, extractCharset(ct));
  if (/text\/html/i.test(ct)) {
    return { headers, textBody: "", htmlBody: decoded };
  }
  return { headers, textBody: decoded, htmlBody: "" };
}

export function parseRawMimeMessage(id: string, accountId: string, raw: string, fallbackDate?: string): TempMailboxMessage {
  const parsed = parseMimeEntity(raw);
  const from = decodeMimeWord(parsed.headers["from"] ?? "");
  const to = decodeMimeWord(parsed.headers["to"] ?? "");
  const subject = decodeMimeWord(parsed.headers["subject"] ?? "(无主题)");
  const date = parsed.headers["date"] ?? fallbackDate ?? new Date().toISOString();
  const ts = Date.parse(date);
  const textBody = (parsed.textBody || stripHtmlToText(parsed.htmlBody)).trim();
  const { codes, links } = extractVerificationArtifacts(subject, parsed.textBody, parsed.htmlBody);
  return {
    id,
    accountId,
    from,
    to,
    subject,
    date,
    timestamp: Number.isFinite(ts) ? ts : Date.now(),
    textPreview: textBody.replace(/\s+/g, " ").slice(0, 180),
    textBody,
    verificationCodes: codes,
    verificationLinks: links,
  };
}

function escapeImapQuoted(val: string): string {
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Minimal native IMAP4rev1 reader over node:tls (or node:net when tls=false for local mock tests).
 * Uses BODY.PEEK[] so messages stay unread.
 */
export async function fetchImapInbox(opts: ImapFetchOptions): Promise<ImapRawMessage[]> {
  const useTls = opts.tls !== false;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const limit = Math.max(1, Math.min(50, opts.limit ?? 20));

  return await new Promise<ImapRawMessage[]>((resolvePromise, rejectPromise) => {
    let settled = false;
    let buffer = "";
    const socket = useTls
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host, timeout: timeoutMs })
      : net.connect({ host: opts.host, port: opts.port });

    const finish = (ok: boolean, val: ImapRawMessage[] | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      try { socket.destroy(); } catch {}
      if (ok) resolvePromise(val as ImapRawMessage[]);
      else rejectPromise(val as Error);
    };

    const hardTimer = setTimeout(() => {
      finish(false, new Error(`IMAP 操作超时（${timeoutMs}ms）`));
    }, timeoutMs);

    socket.setTimeout(timeoutMs, () => {
      finish(false, new Error(`IMAP 连接超时（${timeoutMs}ms）`));
    });
    socket.on("error", (err) => finish(false, err));

    type Waiter = { tag: string; onDone: (lines: string[], literalPayloads: string[]) => void };
    let greetingReceived = false;
    let waiter: Waiter | null = null;
    let collectedLines: string[] = [];
    let collectedLiterals: string[] = [];
    let expectedLiteralBytes = 0;
    let literalAccum = Buffer.alloc(0);

    const processBuffer = () => {
      while (!settled) {
        if (expectedLiteralBytes > 0) {
          const bufBytes = Buffer.from(buffer, "utf8");
          if (bufBytes.length < expectedLiteralBytes) return;
          const payload = bufBytes.subarray(0, expectedLiteralBytes).toString("utf8");
          const rest = bufBytes.subarray(expectedLiteralBytes).toString("utf8");
          literalAccum = Buffer.concat([literalAccum, bufBytes.subarray(0, expectedLiteralBytes)]);
          collectedLiterals.push(payload);
          expectedLiteralBytes = 0;
          buffer = rest;
          continue;
        }
        const nl = buffer.indexOf("\n");
        if (nl < 0) return;
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);

        if (!greetingReceived) {
          if (line.startsWith("* ")) {
            greetingReceived = true;
            if (line.toUpperCase().includes("BYE")) {
              finish(false, new Error(`IMAP 服务器拒绝连接: ${line}`));
              return;
            }
            if (onGreeting) onGreeting();
          }
          continue;
        }

        const litMatch = line.match(/\{(\d+)\}$/);
        if (litMatch) {
          expectedLiteralBytes = parseInt(litMatch[1]!, 10);
          collectedLines.push(line);
          continue;
        }

        collectedLines.push(line);
        if (waiter && line.startsWith(`${waiter.tag} `)) {
          const w = waiter;
          const lines = collectedLines;
          const literals = collectedLiterals;
          waiter = null;
          collectedLines = [];
          collectedLiterals = [];
          w.onDone(lines, literals);
        }
      }
    };

    const sendCmd = (tag: string, cmd: string): Promise<{ status: string; lines: string[]; literals: string[] }> =>
      new Promise((res, rej) => {
        waiter = {
          tag,
          onDone: (lines, literals) => {
            const doneLine = lines[lines.length - 1] ?? "";
            const parts = doneLine.split(" ");
            const status = (parts[1] ?? "").toUpperCase();
            if (status !== "OK") {
              rej(new Error(`IMAP 命令 ${tag} 失败: ${doneLine}`));
              return;
            }
            res({ status, lines, literals });
          },
        };
        try {
          socket.write(`${tag} ${cmd}\r\n`);
        } catch (err) {
          rej(err instanceof Error ? err : new Error(String(err)));
        }
      });

    let onGreeting: (() => void) | null = () => {
      onGreeting = null;
      void (async () => {
        try {
          await sendCmd("A001", `LOGIN ${escapeImapQuoted(opts.user)} ${escapeImapQuoted(opts.password)}`);
          await sendCmd("A002", "SELECT INBOX");
          const searchRes = await sendCmd("A003", "SEARCH ALL");
          const seqNums: string[] = [];
          for (const line of searchRes.lines) {
            if (line.toUpperCase().startsWith("* SEARCH")) {
              const tokens = line.slice("* SEARCH".length).trim().split(/\s+/).filter((t) => /^\d+$/.test(t));
              seqNums.push(...tokens);
            }
          }
          if (seqNums.length === 0) {
            await sendCmd("A005", "LOGOUT").catch(() => {});
            finish(true, []);
            return;
          }
          const picked = seqNums.slice(-limit).reverse();
          const messages: ImapRawMessage[] = [];
          for (let i = 0; i < picked.length; i++) {
            const seq = picked[i]!;
            const fetchTag = `A004_${i}`;
            const fetchRes = await sendCmd(fetchTag, `FETCH ${seq} (BODY.PEEK[])`);
            const raw = fetchRes.literals[0] ?? "";
            if (raw) {
              messages.push({ uid: seq, raw });
            }
          }
          await sendCmd("A005", "LOGOUT").catch(() => {});
          finish(true, messages);
        } catch (err) {
          finish(false, err instanceof Error ? err : new Error(String(err)));
        }
      })();
    };

    socket.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      processBuffer();
    });
  });
}

function toAccountView(acc: TempMailboxAccount): TempMailboxAccountView {
  const hasSecret = Boolean(acc.apiToken || acc.password || acc.accessToken || acc.refreshToken || acc.clientSecret);
  return {
    id: acc.id,
    label: acc.label,
    engine: acc.engine,
    ...(acc.domain ? { domain: acc.domain } : {}),
    ...(acc.address ? { address: acc.address } : {}),
    ...(acc.apiBaseUrl ? { apiBaseUrl: acc.apiBaseUrl } : {}),
    ...(acc.imapHost ? { imapHost: acc.imapHost } : {}),
    ...(acc.imapPort ? { imapPort: acc.imapPort } : {}),
    ...(acc.imapTls !== undefined ? { imapTls: acc.imapTls } : {}),
    ...(acc.username ? { username: acc.username } : {}),
    ...(acc.clientId ? { clientId: acc.clientId } : {}),
    ...(acc.tenantId ? { tenantId: acc.tenantId } : {}),
    hasSecret,
    enabled: acc.enabled,
    lastTestedAt: acc.lastTestedAt,
    lastStatus: acc.lastStatus,
    lastError: acc.lastError,
    createdAt: acc.createdAt,
  };
}

export interface TempEnvMailboxDeps {
  fetchFn?: typeof fetch;
  imapFetchFn?: (opts: ImapFetchOptions) => Promise<ImapRawMessage[]>;
  redactFn?: (text: string) => string;
}

export class TempEnvMailboxManager {
  private accounts: TempMailboxAccount[] = [];
  private aliases: TempMailboxAlias[] = [];
  private readonly fetchFn: typeof fetch;
  private readonly imapFetchFn: (opts: ImapFetchOptions) => Promise<ImapRawMessage[]>;
  private readonly redactFn: (text: string) => string;

  constructor(
    private readonly store: ProfileStore,
    private readonly log: (msg: string) => void = () => {},
    deps: TempEnvMailboxDeps = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.imapFetchFn = deps.imapFetchFn ?? fetchImapInbox;
    this.redactFn = deps.redactFn ?? ((s) => s);
    const savedAccounts = parseJsonPref<TempMailboxAccount[]>(store.getUiPreference(PREF_ACCOUNTS), []);
    this.accounts = Array.isArray(savedAccounts) ? savedAccounts : [];
    const savedAliases = parseJsonPref<TempMailboxAlias[]>(store.getUiPreference(PREF_ALIASES), []);
    this.aliases = Array.isArray(savedAliases) ? savedAliases : [];
  }

  private saveAccounts(): void {
    try {
      this.store.setUiPreference(PREF_ACCOUNTS, JSON.stringify(this.accounts));
    } catch {}
  }

  private saveAliases(): void {
    try {
      this.store.setUiPreference(PREF_ALIASES, JSON.stringify(this.aliases));
    } catch {}
  }

  listAccounts(): TempMailboxAccountView[] {
    return this.accounts.map(toAccountView);
  }

  addAccount(input: {
    label?: string;
    engine: TempMailboxEngine;
    domain?: string;
    address?: string;
    apiBaseUrl?: string;
    apiToken?: string;
    imapHost?: string;
    imapPort?: number;
    imapTls?: boolean;
    username?: string;
    password?: string;
    clientId?: string;
    clientSecret?: string;
    tenantId?: string;
    refreshToken?: string;
    accessToken?: string;
  }): TempMailboxAccountView {
    const engine: TempMailboxEngine =
      input.engine === "imap" || input.engine === "ms_graph" ? input.engine : "cloudflare";
    const label = String(input.label ?? "").trim();
    if (!label) throw new Error("请填写邮箱备注名称");

    const acc: TempMailboxAccount = {
      id: `tmb_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      label,
      engine,
      enabled: true,
      lastTestedAt: 0,
      lastStatus: "unknown",
      lastError: "",
      createdAt: Date.now(),
    };

    if (engine === "cloudflare") {
      const apiBaseUrl = String(input.apiBaseUrl ?? "").trim().replace(/\/+$/, "");
      const domain = String(input.domain ?? "").trim().toLowerCase().replace(/^@/, "");
      if (!apiBaseUrl || !/^https?:\/\//i.test(apiBaseUrl)) {
        throw new Error("请填写有效的 Cloudflare Worker Mail API 地址（http/https）");
      }
      if (!domain) throw new Error("请填写邮箱域名（例如 example.com）");
      acc.apiBaseUrl = apiBaseUrl;
      acc.domain = domain;
      acc.apiToken = String(input.apiToken ?? "").trim();
    } else if (engine === "imap") {
      const imapHost = String(input.imapHost ?? "").trim();
      const imapPort = Number(input.imapPort ?? 993) || 993;
      const username = String(input.username ?? input.address ?? "").trim();
      const password = String(input.password ?? "");
      if (!imapHost || !username || !password) {
        throw new Error("IMAP 模式需要填写服务器地址、账号与授权码/密码");
      }
      acc.imapHost = imapHost;
      acc.imapPort = imapPort;
      acc.imapTls = input.imapTls !== false;
      acc.username = username;
      acc.password = password;
      acc.address = String(input.address ?? username).trim().toLowerCase();
      const domPart = acc.address.split("@")[1];
      if (domPart) acc.domain = domPart;
    } else {
      const address = String(input.address ?? "").trim().toLowerCase();
      const accessToken = String(input.accessToken ?? "").trim();
      const refreshToken = String(input.refreshToken ?? "").trim();
      const clientId = String(input.clientId ?? "").trim();
      if (!accessToken && !(refreshToken && clientId)) {
        throw new Error("Microsoft Graph 模式需要提供 Access Token 或 Refresh Token + Client ID");
      }
      acc.address = address;
      const domPart = address.split("@")[1];
      if (domPart) acc.domain = domPart;
      acc.accessToken = accessToken;
      acc.refreshToken = refreshToken;
      acc.clientId = clientId;
      acc.clientSecret = String(input.clientSecret ?? "").trim();
      acc.tenantId = String(input.tenantId ?? "common").trim() || "common";
    }

    this.accounts.push(acc);
    this.saveAccounts();
    return toAccountView(acc);
  }

  removeAccount(accountId: string): boolean {
    const idx = this.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return false;
    this.accounts.splice(idx, 1);
    this.aliases = this.aliases.filter((al) => al.accountId !== accountId);
    this.saveAccounts();
    this.saveAliases();
    return true;
  }

  async testAccount(accountId: string): Promise<{ ok: boolean; account: TempMailboxAccountView; messageCount?: number; error?: string }> {
    const acc = this.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error(`邮箱账号不存在：${accountId}`);
    try {
      const msgs = await this.fetchMessages({ accountId, limit: 5 });
      acc.lastTestedAt = Date.now();
      acc.lastStatus = "ok";
      acc.lastError = "";
      this.saveAccounts();
      return { ok: true, account: toAccountView(acc), messageCount: msgs.length };
    } catch (err) {
      const safeErr = this.redactFn(err instanceof Error ? err.message : String(err));
      acc.lastTestedAt = Date.now();
      acc.lastStatus = "error";
      acc.lastError = safeErr.slice(0, 200);
      this.saveAccounts();
      return { ok: false, account: toAccountView(acc), error: acc.lastError };
    }
  }

  listAliases(accountId?: string): TempMailboxAlias[] {
    const list = accountId ? this.aliases.filter((a) => a.accountId === accountId) : this.aliases;
    return [...list].sort((a, b) => b.createdAt - a.createdAt).map((a) => ({ ...a, usedSites: [...a.usedSites] }));
  }

  generateAlias(input: {
    accountId: string;
    prefix?: string;
    site?: string;
    note?: string;
    customAddress?: string;
  }): TempMailboxAlias {
    const acc = this.accounts.find((a) => a.id === input.accountId);
    if (!acc) throw new Error(`邮箱账号不存在：${input.accountId}`);

    const site = input.site ? normalizeSiteTag(input.site) : "";
    let address = "";

    if (input.customAddress?.trim()) {
      address = input.customAddress.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
        throw new Error("自定义别名邮箱格式无效");
      }
    } else if (acc.engine === "cloudflare") {
      const domain = acc.domain ?? "";
      if (!domain) throw new Error("Cloudflare 邮箱账号未配置域名");
      const rawPrefix = (input.prefix ?? "mnx").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "") || "mnx";
      const suffix = randomBytes(3).toString("hex");
      address = `${rawPrefix}.${suffix}@${domain}`;
    } else {
      const baseAddr = (acc.address || acc.username || "").trim().toLowerCase();
      const atIdx = baseAddr.indexOf("@");
      if (atIdx <= 0) throw new Error("当前邮箱账号未配置基础邮箱地址，请填写自定义别名");
      const local = baseAddr.slice(0, atIdx).split("+")[0]!;
      const domain = baseAddr.slice(atIdx + 1);
      const tagBase = (input.prefix || site.split(".")[0] || "mnx").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "mnx";
      const suffix = randomBytes(2).toString("hex");
      address = `${local}+${tagBase}.${suffix}@${domain}`;
    }

    if (this.aliases.some((a) => a.address.toLowerCase() === address.toLowerCase())) {
      throw new Error(`别名地址已存在（防重复拦截）：${address}`);
    }

    const alias: TempMailboxAlias = {
      id: `tma_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      accountId: acc.id,
      address,
      label: input.prefix?.trim() || site || address.split("@")[0]!,
      note: input.note?.trim() ?? "",
      usedSites: site ? [site] : [],
      createdAt: Date.now(),
      lastCheckedAt: 0,
    };
    this.aliases.push(alias);
    this.saveAliases();
    return { ...alias, usedSites: [...alias.usedSites] };
  }

  markAliasSiteUsed(aliasId: string, site: string): TempMailboxAlias {
    const alias = this.aliases.find((a) => a.id === aliasId);
    if (!alias) throw new Error(`邮箱别名不存在：${aliasId}`);
    const norm = normalizeSiteTag(site);
    if (!norm) throw new Error("站点名称无效");
    if (!alias.usedSites.includes(norm)) {
      alias.usedSites.push(norm);
      this.saveAliases();
    }
    return { ...alias, usedSites: [...alias.usedSites] };
  }

  checkSiteUsage(site: string): { site: string; used: boolean; aliases: TempMailboxAlias[] } {
    const norm = normalizeSiteTag(site);
    if (!norm) return { site: "", used: false, aliases: [] };
    const matched = this.aliases
      .filter((a) => a.usedSites.some((s) => s === norm || norm.endsWith(`.${s}`) || s.endsWith(`.${norm}`)))
      .map((a) => ({ ...a, usedSites: [...a.usedSites] }));
    return { site: norm, used: matched.length > 0, aliases: matched };
  }

  removeAlias(aliasId: string): boolean {
    const idx = this.aliases.findIndex((a) => a.id === aliasId);
    if (idx < 0) return false;
    this.aliases.splice(idx, 1);
    this.saveAliases();
    return true;
  }

  private async resolveMsGraphAccessToken(acc: TempMailboxAccount): Promise<string> {
    if (acc.refreshToken && acc.clientId) {
      const tenant = encodeURIComponent(acc.tenantId || "common");
      const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
      const body = new URLSearchParams({
        client_id: acc.clientId,
        grant_type: "refresh_token",
        refresh_token: acc.refreshToken,
        scope: "https://graph.microsoft.com/Mail.Read offline_access",
      });
      if (acc.clientSecret) body.set("client_secret", acc.clientSecret);
      const res = await this.fetchFn(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        if (acc.accessToken) return acc.accessToken;
        throw new Error(`Microsoft OAuth2 刷新令牌失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { access_token?: string; refresh_token?: string };
      if (data.access_token) {
        acc.accessToken = data.access_token;
        if (data.refresh_token) acc.refreshToken = data.refresh_token;
        this.saveAccounts();
        return data.access_token;
      }
    }
    if (acc.accessToken) return acc.accessToken;
    throw new Error("Microsoft Graph 缺少有效的 Access Token");
  }

  async fetchMessages(opts: {
    accountId: string;
    aliasAddress?: string;
    limit?: number;
  }): Promise<TempMailboxMessage[]> {
    const acc = this.accounts.find((a) => a.id === opts.accountId);
    if (!acc) throw new Error(`邮箱账号不存在：${opts.accountId}`);
    const limit = Math.max(1, Math.min(50, opts.limit ?? 20));
    const aliasFilter = opts.aliasAddress?.trim().toLowerCase() ?? "";

    let messages: TempMailboxMessage[] = [];

    if (acc.engine === "cloudflare") {
      const base = acc.apiBaseUrl ?? "";
      const url = new URL(`${base}/api/mails`);
      url.searchParams.set("limit", String(limit));
      url.searchParams.set("offset", "0");
      if (aliasFilter) url.searchParams.set("address", aliasFilter);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (acc.apiToken) {
        headers.Authorization = `Bearer ${acc.apiToken}`;
        headers["x-admin-auth"] = acc.apiToken;
      }
      const res = await this.fetchFn(url.toString(), { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        throw new Error(`Cloudflare Mail API 请求失败（HTTP ${res.status}）`);
      }
      const json = (await res.json()) as Record<string, unknown>;
      const rawList = Array.isArray(json)
        ? json
        : Array.isArray(json.results)
          ? json.results
          : Array.isArray(json.mails)
            ? json.mails
            : Array.isArray(json.messages)
              ? json.messages
              : Array.isArray(json.data)
                ? json.data
                : [];
      for (const item of rawList as Array<Record<string, unknown>>) {
        const rawStr = typeof item.raw === "string" ? item.raw : "";
        const id = String(item.id ?? item.message_id ?? randomUUID());
        if (rawStr && /\r?\n\r?\n/.test(rawStr) && /^(?:from|to|subject|date|received):/im.test(rawStr)) {
          messages.push(parseRawMimeMessage(id, acc.id, rawStr, String(item.created_at ?? item.date ?? "")));
          continue;
        }
        const from = decodeMimeWord(String(item.source ?? item.from ?? item.sender ?? ""));
        const to = decodeMimeWord(String(item.address ?? item.to ?? ""));
        const subject = decodeMimeWord(String(item.subject ?? "(无主题)"));
        const text = String(item.text ?? item.body_text ?? item.content ?? "");
        const html = String(item.html ?? item.body_html ?? "");
        const date = String(item.created_at ?? item.date ?? new Date().toISOString());
        const ts = Date.parse(date);
        const finalText = (text || stripHtmlToText(html)).trim();
        const { codes, links } = extractVerificationArtifacts(subject, text, html);
        messages.push({
          id,
          accountId: acc.id,
          from,
          to,
          subject,
          date,
          timestamp: Number.isFinite(ts) ? ts : Date.now(),
          textPreview: finalText.replace(/\s+/g, " ").slice(0, 180),
          textBody: finalText,
          verificationCodes: codes,
          verificationLinks: links,
        });
      }
    } else if (acc.engine === "imap") {
      const rawMsgs = await this.imapFetchFn({
        host: acc.imapHost ?? "",
        port: acc.imapPort ?? 993,
        tls: acc.imapTls !== false,
        user: acc.username ?? "",
        password: acc.password ?? "",
        limit,
        timeoutMs: 10_000,
      });
      messages = rawMsgs.map((rm) => parseRawMimeMessage(rm.uid, acc.id, rm.raw, rm.internalDate));
    } else {
      const token = await this.resolveMsGraphAccessToken(acc);
      const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
      url.searchParams.set("$top", String(limit));
      url.searchParams.set("$orderby", "receivedDateTime desc");
      url.searchParams.set("$select", "id,subject,from,toRecipients,receivedDateTime,bodyPreview,body");
      const res = await this.fetchFn(url.toString(), {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`Microsoft Graph 邮件拉取失败（HTTP ${res.status}）`);
      }
      const data = (await res.json()) as { value?: Array<Record<string, any>> };
      const list = Array.isArray(data.value) ? data.value : [];
      for (const item of list) {
        const subject = String(item.subject ?? "(无主题)");
        const from = String(item.from?.emailAddress?.address ?? item.from?.emailAddress?.name ?? "");
        const toList = Array.isArray(item.toRecipients)
          ? item.toRecipients.map((r: any) => String(r?.emailAddress?.address ?? "")).filter(Boolean).join(", ")
          : "";
        const date = String(item.receivedDateTime ?? new Date().toISOString());
        const ts = Date.parse(date);
        const bodyType = String(item.body?.contentType ?? "").toLowerCase();
        const rawBody = String(item.body?.content ?? "");
        const textBodyRaw = bodyType === "html" ? "" : rawBody;
        const htmlBodyRaw = bodyType === "html" ? rawBody : "";
        const finalText = (textBodyRaw || stripHtmlToText(htmlBodyRaw) || String(item.bodyPreview ?? "")).trim();
        const { codes, links } = extractVerificationArtifacts(subject, textBodyRaw, htmlBodyRaw);
        messages.push({
          id: String(item.id ?? randomUUID()),
          accountId: acc.id,
          from,
          to: toList,
          subject,
          date,
          timestamp: Number.isFinite(ts) ? ts : Date.now(),
          textPreview: finalText.replace(/\s+/g, " ").slice(0, 180),
          textBody: finalText,
          verificationCodes: codes,
          verificationLinks: links,
        });
      }
    }

    if (aliasFilter) {
      messages = messages.filter((m) => !m.to || m.to.toLowerCase().includes(aliasFilter));
      const matchedAlias = this.aliases.find((a) => a.accountId === acc.id && a.address.toLowerCase() === aliasFilter);
      if (matchedAlias) {
        matchedAlias.lastCheckedAt = Date.now();
        this.saveAliases();
      }
    }

    messages.sort((a, b) => b.timestamp - a.timestamp);
    this.log(`temp-env mailbox fetched ${messages.length} msg(s) from ${acc.engine}:${acc.id}`);
    return messages;
  }
}

const mailboxMap = new WeakMap<ProfileStore, TempEnvMailboxManager>();

export function getOrCreateTempEnvMailbox(
  store: ProfileStore,
  log?: (msg: string) => void,
  override?: TempEnvMailboxManager,
  deps?: TempEnvMailboxDeps,
): TempEnvMailboxManager {
  if (override) return override;
  const existing = mailboxMap.get(store);
  if (existing) return existing;
  const created = new TempEnvMailboxManager(store, log, deps);
  mailboxMap.set(store, created);
  return created;
}
