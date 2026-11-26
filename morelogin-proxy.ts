import type { ProxySpec, ProxyType } from "./types.ts";

export type ProxyProtocolChoice = "auto" | "http" | "https" | "socks5" | "ssh";

export interface ParsedMoreLoginProxy extends ProxySpec {
  refreshUrl?: string;
  proxyGroup?: string;
  proxyName?: string;
  /** Canonical "host:port[:user[:pass]]" accepted by AliasMode's parseStrictProxy. */
  legacyString: string;
  /** Redacted "type://host:port" for safe UI display. */
  displayString: string;
  /** Unique identity key for duplicate detection. */
  dedupeKey: string;
}

function normalizeProtocol(proto: string, fallback: ProxyType): ProxyType {
  const clean = proto.trim().toLowerCase().replace(/:$/, "");
  if (!clean || clean === "auto") return fallback;
  if (clean === "http") return "http";
  if (clean === "https") return "https";
  if (clean === "socks" || clean === "socks5" || clean === "socks5h" || clean === "socks4") return "socks5";
  if (clean === "ssh") {
    throw new Error("SSH 隧道代理需先在本地映射为 SOCKS5 端口（当前支持 HTTP、HTTPS、SOCKS5）");
  }
  throw new Error(`不支持的代理协议 "${clean}"（仅支持 HTTP、HTTPS、SOCKS5）`);
}

function safeDecode(value: string): string {
  try {
    return value.includes("%") ? decodeURIComponent(value) : value;
  } catch {
    return value;
  }
}

function isIpv6Literal(value: string): boolean {
  try {
    return new URL(`http://[${value}]/`).hostname.length > 2;
  } catch {
    return false;
  }
}

function isValidPortString(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function formatHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

function finalize(
  type: ProxyType,
  rawHost: string,
  rawPort: string,
  user: string,
  pass: string,
  meta: { refreshUrl?: string; proxyGroup?: string; proxyName?: string } = {},
): ParsedMoreLoginProxy {
  const host = rawHost.trim().replace(/^\[|\]$/g, "");
  if (!host) throw new Error("代理 Host 不能为空");
  if (!isValidPortString(rawPort.trim())) {
    throw new Error(`无效的代理端口: ${rawPort || "(空)"}`);
  }
  if (!user && pass) throw new Error("填写代理密码时必须同时提供代理账号");
  const port = String(Number(rawPort.trim()));
  const formattedHost = formatHost(host);
  const legacyString = user
    ? `${formattedHost}:${port}:${user}:${pass}`
    : `${formattedHost}:${port}`;
  const displayString = `${type}://${formattedHost}:${port}`;
  const dedupeKey = `${type}://${formattedHost.toLowerCase()}:${port}:${user}:${pass}`;
  return {
    type,
    host,
    port,
    user,
    pass,
    ...(meta.refreshUrl ? { refreshUrl: meta.refreshUrl } : {}),
    ...(meta.proxyGroup ? { proxyGroup: meta.proxyGroup } : {}),
    ...(meta.proxyName ? { proxyName: meta.proxyName } : {}),
    legacyString,
    displayString,
    dedupeKey,
  };
}

/**
 * Strip optional MoreLogin trailing metadata tokens in any order:
 *   - [刷新URL]
 *   - {分组}
 *   - (代理名称)
 * Careful never to strip an IPv6 literal `[2001:db8::1]:8000` (which is always followed by `:<port>`).
 */
function extractMoreLoginTrailingMeta(input: string): {
  core: string;
  refreshUrl?: string;
  proxyGroup?: string;
  proxyName?: string;
} {
  let core = input.trim();
  let refreshUrl: string | undefined;
  let proxyGroup: string | undefined;
  let proxyName: string | undefined;

  let changed = true;
  while (changed) {
    changed = false;
    const nameMatch = core.match(/^(.*\S)\s*\(([^()]*)\)$/);
    if (nameMatch) {
      core = nameMatch[1]!.trim();
      if (nameMatch[2]!.trim()) proxyName = nameMatch[2]!.trim();
      changed = true;
      continue;
    }
    const groupMatch = core.match(/^(.*\S)\s*\{([^{}]*)\}$/);
    if (groupMatch) {
      core = groupMatch[1]!.trim();
      if (groupMatch[2]!.trim()) proxyGroup = groupMatch[2]!.trim();
      changed = true;
      continue;
    }
    // Trailing [refreshUrl] has NO `:port` after `]`, so it never collides with `[ipv6]:8000`
    const refreshMatch = core.match(/^(.*\S)\s*\[([^\[\]]*)\]$/);
    if (refreshMatch) {
      core = refreshMatch[1]!.trim();
      if (refreshMatch[2]!.trim()) refreshUrl = refreshMatch[2]!.trim();
      changed = true;
    }
  }

  return { core, refreshUrl, proxyGroup, proxyName };
}

/**
 * Parse a single proxy line in ANY MoreLogin or AliasMode format:
 *   【IPv4】
 *     - 代理类型://代理host:代理端口:代理账号:代理密码[刷新URL]{分组}(代理名称)
 *     - 代理类型://代理账号:代理密码@代理host:代理端口[刷新URL]{分组}(代理名称)
 *     - 代理host:代理端口:代理账号:代理密码[刷新URL]{分组}(代理名称)
 *     - 代理host:代理端口
 *     - 代理账号:代理密码@代理host:代理端口  或  代理host:代理端口@代理账号:代理密码
 *   【IPv6】
 *     - 代理类型://[代理host]:代理端口:代理账号:代理密码[刷新URL]{分组}(代理名称)
 *     - 代理类型://代理账号:代理密码@[代理host]:代理端口[刷新URL]{分组}(代理名称)
 *     - [代理host]:代理端口:代理账号:代理密码[刷新URL]{分组}(代理名称)
 *   【表格复制】
 *     - host\tport\tuser\tpass
 *
 *   Rule #2 (MoreLogin specification):
 *     When `protocolChoice === "auto"` and no `协议://` prefix is present, defaults to `socks5`
 *     (unless `defaultWhenBare` overrides it, e.g. when typing in a single-field HTTP form).
 */
export function parseMoreLoginProxy(
  input: string,
  protocolChoice: ProxyProtocolChoice = "auto",
  defaultWhenBare: ProxyType = "socks5",
): ParsedMoreLoginProxy {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("代理内容为空");

  const { core, refreshUrl, proxyGroup, proxyName } = extractMoreLoginTrailingMeta(trimmed);
  let raw = core;

  // Normalize Excel/TSV tab-separated or multi-space columns ("host\tport\tuser\tpass")
  if (raw.includes("\t") || (!raw.includes(":") && /\s+/.test(raw))) {
    raw = raw.trim().split(/\t+|\s+/).join(":");
  }

  const fallbackType: ProxyType =
    protocolChoice === "auto" ? defaultWhenBare : normalizeProtocol(protocolChoice, defaultWhenBare);

  // Extract optional leading scheme:// (case-insensitive: HTTP://, socks5://, https://)
  let explicitScheme = "";
  const schemeMatch = raw.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i);
  if (schemeMatch) {
    explicitScheme = schemeMatch[1]!;
    raw = schemeMatch[2]!;
  }
  const resolvedType = explicitScheme
    ? protocolChoice === "auto"
      ? normalizeProtocol(explicitScheme, fallbackType)
      : normalizeProtocol(protocolChoice, normalizeProtocol(explicitScheme, fallbackType))
    : fallbackType;

  // Strip trailing slash when pasted as URL without path
  raw = raw.replace(/\/+$/, "").trim();
  const meta = { refreshUrl, proxyGroup, proxyName };

  // Case A: Contains '@' -> either `user:pass@host:port` (standard) OR `host:port@user:pass`
  if (raw.includes("@")) {
    const atIdx = raw.lastIndexOf("@");
    const leftPart = raw.slice(0, atIdx);
    const rightPart = raw.slice(atIdx + 1);

    const parseHostPort = (hp: string): { host: string; port: string } | null => {
      const v6 = hp.match(/^\[([^\]]+)\]:(\d+)$/);
      if (v6 && isValidPortString(v6[2]!)) return { host: v6[1]!, port: v6[2]! };
      const idx = hp.lastIndexOf(":");
      if (idx <= 0) return null;
      const h = hp.slice(0, idx);
      const p = hp.slice(idx + 1);
      if (!h || h.includes(":") || !isValidPortString(p)) return null;
      return { host: h, port: p };
    };

    const parseUserPass = (up: string): { user: string; pass: string } => {
      const idx = up.indexOf(":");
      return idx === -1
        ? { user: safeDecode(up), pass: "" }
        : { user: safeDecode(up.slice(0, idx)), pass: safeDecode(up.slice(idx + 1)) };
    };

    const rightHp = parseHostPort(rightPart);
    if (rightHp) {
      const { user, pass } = parseUserPass(leftPart);
      return finalize(resolvedType, rightHp.host, rightHp.port, user, pass, meta);
    }

    // Fallback: `host:port@user:pass`
    const firstAt = raw.indexOf("@");
    const leftHp = parseHostPort(raw.slice(0, firstAt));
    if (leftHp) {
      const { user, pass } = parseUserPass(raw.slice(firstAt + 1));
      return finalize(resolvedType, leftHp.host, leftHp.port, user, pass, meta);
    }

    throw new Error("代理端口缺失或格式错误");
  }

  // Case B: Bracketed IPv6 `[host]:port[:user[:pass]]`
  const ipv6Match = raw.match(/^\[([^\]]+)\]:(\d+)(?::([^:]*)(?::(.*))?)?$/);
  if (ipv6Match) {
    return finalize(
      resolvedType,
      ipv6Match[1]!,
      ipv6Match[2]!,
      safeDecode(ipv6Match[3] ?? ""),
      safeDecode(ipv6Match[4] ?? ""),
      meta,
    );
  }

  // Case C: `host:port[:user[:pass]]` (including unbracketed IPv6)
  const parts = raw.split(":");
  if (parts.length < 2) {
    throw new Error("无效的代理格式（示例：host:port:账号:密码 或 socks5://账号:密码@host:port）");
  }
  let portIndex = 1;
  for (const candidate of [parts.length - 3, parts.length - 1]) {
    if (candidate >= 2 && isValidPortString(parts[candidate]!) && isIpv6Literal(parts.slice(0, candidate).join(":"))) {
      portIndex = candidate;
      break;
    }
  }
  return finalize(
    resolvedType,
    parts.slice(0, portIndex).join(":"),
    parts[portIndex]!,
    safeDecode(parts[portIndex + 1] ?? ""),
    safeDecode(parts.slice(portIndex + 2).join(":")),
    meta,
  );
}
