/** Network egress detection, TUN discovery, and local proxy settings for MlioNix. */

import { networkInterfaces } from "node:os";
import { connect as netConnect } from "node:net";
import { execFileSync } from "node:child_process";
import { fetchDirectEgress, resolveEgressEndpointsForChannel, type EgressInfo } from "./egress.ts";
import { startProxyRelay, type UpstreamProxy } from "./proxy-relay.ts";
import type { IpLookupChannel } from "./settings-presets.ts";

export type LocalProxyConfigMode = "auto" | "http" | "socks5";

export interface NetworkProxySettings {
  useLocalProxy: boolean;
  mode: LocalProxyConfigMode;
  host: string;
  port: number;
}

export interface NetworkCheckResult {
  ok: boolean;
  ip?: string;
  location?: string;
  country?: string;
  region?: string;
  city?: string;
  latencyMs?: number;
  tunDetected: boolean;
  tunName?: string;
  detectedProxy?: { type: "http" | "socks5"; host: string; port: number };
  /** Compact label for the hover card (e.g. "TUN模式", "直连", "HTTP 127.0.0.1:7890"). */
  proxyInfoShort: string;
  /** Detailed label for the Network Settings modal (e.g. "发现Tun模式-优先"). */
  proxyInfoDetail: string;
  error?: string;
  checkedAt: string;
  log: string;
}

export const DEFAULT_NETWORK_PROXY_SETTINGS: NetworkProxySettings = {
  useLocalProxy: false,
  mode: "auto",
  host: "127.0.0.1",
  port: 0,
};

export function parseNetworkProxySettings(raw: unknown): NetworkProxySettings {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return { ...DEFAULT_NETWORK_PROXY_SETTINGS };
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return { ...DEFAULT_NETWORK_PROXY_SETTINGS };
  const mode: LocalProxyConfigMode =
    obj.mode === "http" || obj.mode === "socks5" || obj.mode === "auto" ? obj.mode : "auto";
  const host = typeof obj.host === "string" && obj.host.trim() ? obj.host.trim() : "127.0.0.1";
  const rawPort = Number(obj.port);
  const port = Number.isFinite(rawPort) ? Math.max(0, Math.min(65535, Math.trunc(rawPort))) : 0;
  return {
    useLocalProxy: obj.useLocalProxy === true,
    mode,
    host,
    port,
  };
}

const TUN_NAME_RE = /\b(utun|tun|wintun|clash|mihomo|sing-?box|meta|flclash|verge|nekobox|nekoray|v2ray|xray|shadowrocket|surge|wireguard|wg\d*|tailscale|tap|vpn)\b|wintun|utun\d+|tun\d+|clash|mihomo|singbox/i;

export function detectTunInterface(): { detected: boolean; name?: string } {
  try {
    const ifaces = networkInterfaces();
    for (const [name, addrs] of Object.entries(ifaces)) {
      if (!addrs || addrs.length === 0) continue;
      const active = addrs.some((a) => !a.internal && !!a.address);
      if (!active) continue;
      if (TUN_NAME_RE.test(name)) {
        return { detected: true, name };
      }
    }
  } catch {
    // Best-effort detection only.
  }
  return { detected: false };
}

function probeTcpPort(host: string, port: number, timeoutMs = 280): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host, port });
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function readWindowsSystemProxy(): { type: "http" | "socks5"; host: string; port: number } | null {
  if (process.platform !== "win32") return null;
  try {
    const out = execFileSync(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { encoding: "utf8", timeout: 1500, windowsHide: true },
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out);
    if (!enabled || parseInt(enabled[1]!, 16) !== 1) return null;
    const serverMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out);
    if (!serverMatch) return null;
    const raw = serverMatch[1]!.trim();
    const parts = raw.split(";").map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const socksMatch = /^socks(?:5)?=(.+):(\d+)$/i.exec(part);
      if (socksMatch) {
        return { type: "socks5", host: socksMatch[1]!, port: Number(socksMatch[2]) };
      }
      const httpMatch = /^(?:https?=)?([^=:\s]+):(\d+)$/i.exec(part);
      if (httpMatch) {
        return { type: "http", host: httpMatch[1]!, port: Number(httpMatch[2]) };
      }
    }
  } catch {
    // Ignore registry read failures.
  }
  return null;
}

function readEnvProxy(): { type: "http" | "socks5"; host: string; port: number } | null {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy;
  if (!raw) return null;
  try {
    const parsed = new URL(raw.includes("://") ? raw : `http://${raw}`);
    const port = Number(parsed.port);
    if (!parsed.hostname || !Number.isFinite(port) || port <= 0) return null;
    const type: "http" | "socks5" = parsed.protocol.startsWith("socks") ? "socks5" : "http";
    return { type, host: parsed.hostname, port };
  } catch {
    return null;
  }
}

const COMMON_LOCAL_PROXY_PORTS: ReadonlyArray<{ port: number; type: "http" | "socks5" }> = [
  { port: 7897, type: "http" },
  { port: 7890, type: "http" },
  { port: 7891, type: "socks5" },
  { port: 10809, type: "http" },
  { port: 10808, type: "socks5" },
  { port: 2081, type: "http" },
  { port: 2080, type: "socks5" },
  { port: 1080, type: "socks5" },
  { port: 8888, type: "http" },
  { port: 8118, type: "http" },
];

export async function detectLocalProxy(): Promise<{ type: "http" | "socks5"; host: string; port: number } | null> {
  const fromSys = readWindowsSystemProxy() ?? readEnvProxy();
  if (fromSys) {
    const alive = await probeTcpPort(fromSys.host, fromSys.port, 350);
    if (alive) return fromSys;
  }
  const results = await Promise.all(
    COMMON_LOCAL_PROXY_PORTS.map(async (entry) => ({
      ...entry,
      ok: await probeTcpPort("127.0.0.1", entry.port, 280),
    })),
  );
  const found = results.find((r) => r.ok);
  return found ? { type: found.type, host: "127.0.0.1", port: found.port } : null;
}

const COUNTRY_ZH: Record<string, string> = {
  US: "美国", "UNITED STATES": "美国",
  CN: "中国", CHINA: "中国",
  HK: "中国香港", "HONG KONG": "中国香港",
  TW: "中国台湾", TAIWAN: "中国台湾",
  MO: "中国澳门", MACAO: "中国澳门",
  JP: "日本", JAPAN: "日本",
  KR: "韩国", "SOUTH KOREA": "韩国",
  SG: "新加坡", SINGAPORE: "新加坡",
  GB: "英国", UK: "英国", "UNITED KINGDOM": "英国",
  DE: "德国", GERMANY: "德国",
  FR: "法国", FRANCE: "法国",
  NL: "荷兰", NETHERLANDS: "荷兰",
  CA: "加拿大", CANADA: "加拿大",
  AU: "澳大利亚", AUSTRALIA: "澳大利亚",
  RU: "俄罗斯", RUSSIA: "俄罗斯",
  IN: "印度", INDIA: "印度",
  TH: "泰国", THAILAND: "泰国",
  VN: "越南", VIETNAM: "越南",
  MY: "马来西亚", MALAYSIA: "马来西亚",
  PH: "菲律宾", PHILIPPINES: "菲律宾",
  ID: "印度尼西亚", INDONESIA: "印度尼西亚",
  BR: "巴西", BRAZIL: "巴西",
  IT: "意大利", ITALY: "意大利",
  ES: "西班牙", SPAIN: "西班牙",
  CH: "瑞士", SWITZERLAND: "瑞士",
  SE: "瑞典", SWEDEN: "瑞典",
  TR: "土耳其", TURKEY: "土耳其",
  AE: "阿联酋",
};

const CITY_ZH: Record<string, string> = {
  "los angeles": "洛杉矶",
  "san jose": "圣何塞",
  "san francisco": "旧金山",
  "new york": "纽约",
  "seattle": "西雅图",
  "dallas": "达拉斯",
  "chicago": "芝加哥",
  "miami": "迈阿密",
  "ashburn": "阿什本",
  "las vegas": "拉斯维加斯",
  "phoenix": "凤凰城",
  "santa clara": "圣克拉拉",
  "tokyo": "东京",
  "osaka": "大阪",
  "seoul": "首尔",
  "singapore": "新加坡",
  "hong kong": "香港",
  "taipei": "台北",
  "london": "伦敦",
  "frankfurt": "法兰克福",
  "amsterdam": "阿姆斯特丹",
  "paris": "巴黎",
  "toronto": "多伦多",
  "vancouver": "温哥华",
  "sydney": "悉尼",
  "melbourne": "墨尔本",
  "beijing": "北京",
  "shanghai": "上海",
  "shenzhen": "深圳",
  "guangzhou": "广州",
  "hangzhou": "杭州",
  "chengdu": "成都",
};

export function formatLocationZh(info: EgressInfo): string {
  const rawCountry = info.country?.trim() ?? "";
  const rawCity = info.city?.trim() ?? "";
  const rawRegion = info.region?.trim() ?? "";
  const country = rawCountry ? (COUNTRY_ZH[rawCountry.toUpperCase()] ?? rawCountry) : "";
  const city = rawCity ? (CITY_ZH[rawCity.toLowerCase()] ?? rawCity) : "";
  const region = rawRegion ? (CITY_ZH[rawRegion.toLowerCase()] ?? rawRegion) : "";
  const place = city || region;
  if (country && place && place !== country) return `${country}-${place}`;
  return country || place || "未知";
}

async function fetchViaLocalProxy(
  proxy: { type: "http" | "socks5"; host: string; port: number },
  channel?: IpLookupChannel,
): Promise<{ info: EgressInfo | null; endpoint?: string; error?: string }> {
  const upstream: UpstreamProxy = {
    type: proxy.type,
    host: proxy.host,
    port: proxy.port,
    user: "",
    pass: "",
  };
  const relay = await startProxyRelay(upstream, { handshakeTimeoutMs: 8000 });
  try {
    const endpoints = resolveEgressEndpointsForChannel(channel);
    let usedEndpoint: string | undefined;
    const proxyUrl = `http://127.0.0.1:${relay.port}`;
    const proxiedFetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      fetch(input, { ...(init ?? {}), proxy: proxyUrl } as unknown as RequestInit)) as typeof fetch;
    const info = await fetchDirectEgress(
      {
        endpoints,
        timeoutMs: 8000,
        onEndpointUsed: (ep) => { usedEndpoint = ep; },
      },
      proxiedFetch,
    );
    return { info, endpoint: usedEndpoint };
  } catch (err) {
    return { info: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try { relay.close(); } catch {}
  }
}

export async function runNetworkCheck(
  settings: NetworkProxySettings,
  channel?: IpLookupChannel,
): Promise<NetworkCheckResult> {
  const checkedAt = new Date().toISOString();
  const logs: string[] = [
    `[MlioNix Network Check] ${checkedAt}`,
    `config: useLocalProxy=${settings.useLocalProxy} mode=${settings.mode} host=${settings.host} port=${settings.port}`,
  ];
  const tun = detectTunInterface();
  logs.push(`tun: detected=${tun.detected}${tun.name ? ` iface=${tun.name}` : ""}`);

  let detectedProxy: { type: "http" | "socks5"; host: string; port: number } | undefined;
  let useProxy: { type: "http" | "socks5"; host: string; port: number } | null = null;
  let proxyInfoShort = tun.detected ? "TUN模式" : "直连";
  let proxyInfoDetail = tun.detected ? "发现Tun模式-优先" : "直连";

  if (settings.useLocalProxy) {
    if (settings.mode === "http" || settings.mode === "socks5") {
      if (!settings.host.trim() || settings.port <= 0 || settings.port > 65535) {
        logs.push("error: invalid manual proxy host or port");
        return {
          ok: false,
          tunDetected: tun.detected,
          tunName: tun.name,
          proxyInfoShort: `${settings.mode.toUpperCase()} 未配置`,
          proxyInfoDetail: "请填写有效的代理地址与端口",
          error: "请填写有效的代理地址与端口",
          checkedAt,
          log: logs.join("\n"),
        };
      }
      useProxy = { type: settings.mode, host: settings.host.trim(), port: settings.port };
      proxyInfoShort = `${settings.mode.toUpperCase()} ${useProxy.host}:${useProxy.port}`;
      proxyInfoDetail = `手动${settings.mode.toUpperCase()} (${useProxy.host}:${useProxy.port})`;
    } else {
      // Auto mode: detect local proxy, but note TUN priority if TUN is active
      const probed = await detectLocalProxy();
      if (probed) {
        detectedProxy = probed;
        logs.push(`auto-proxy: found ${probed.type}://${probed.host}:${probed.port}`);
        if (tun.detected) {
          proxyInfoShort = "TUN模式";
          proxyInfoDetail = "发现Tun模式-优先";
        } else {
          useProxy = probed;
          proxyInfoShort = `${probed.type.toUpperCase()} ${probed.host}:${probed.port}`;
          proxyInfoDetail = `自动检测 (${probed.type.toUpperCase()} ${probed.host}:${probed.port})`;
        }
      } else {
        logs.push("auto-proxy: no local proxy port listening");
        if (tun.detected) {
          proxyInfoShort = "TUN模式";
          proxyInfoDetail = "发现Tun模式-优先";
        } else {
          proxyInfoShort = "直连";
          proxyInfoDetail = "未发现本地代理，使用直连";
        }
      }
    }
  }

  const startedAt = Date.now();
  let info: EgressInfo | null = null;
  let usedEndpoint: string | undefined;
  let errorMsg: string | undefined;

  if (useProxy) {
    logs.push(`probing via proxy: ${useProxy.type}://${useProxy.host}:${useProxy.port}`);
    const res = await fetchViaLocalProxy(useProxy, channel);
    info = res.info;
    usedEndpoint = res.endpoint;
    errorMsg = res.error;
  } else {
    logs.push(`probing direct/tun egress (channel=${channel ?? "default"})`);
    info = await fetchDirectEgress({
      channel,
      timeoutMs: 10_000,
      onEndpointUsed: (ep) => { usedEndpoint = ep; },
    });
  }

  const latencyMs = Math.max(1, Date.now() - startedAt);
  if (info) {
    const location = formatLocationZh(info);
    logs.push(`endpoint: ${usedEndpoint ?? "default"}`);
    logs.push(`result: OK ip=${info.ip} location=${location} latency=${latencyMs}ms`);
    return {
      ok: true,
      ip: info.ip,
      location,
      country: info.country,
      region: info.region,
      city: info.city,
      latencyMs,
      tunDetected: tun.detected,
      tunName: tun.name,
      ...(detectedProxy ? { detectedProxy } : {}),
      proxyInfoShort,
      proxyInfoDetail,
      checkedAt,
      log: logs.join("\n"),
    };
  }

  const errText = errorMsg || "网络连接检测失败";
  logs.push(`result: FAILED latency=${latencyMs}ms error=${errText}`);
  return {
    ok: false,
    latencyMs,
    tunDetected: tun.detected,
    tunName: tun.name,
    ...(detectedProxy ? { detectedProxy } : {}),
    proxyInfoShort,
    proxyInfoDetail,
    error: errText,
    checkedAt,
    log: logs.join("\n"),
  };
}
