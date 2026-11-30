/** Shared direct/browser diagnostic egress lookup and validation. */

import { canonicalIp } from "./ip.ts";
import type { IpLookupChannel } from "./settings-presets.ts";

export const DEFAULT_EGRESS_ENDPOINTS = [
  "https://ipinfo.io/json",
  // Dual-stack, so proxies with an IPv6-only exit still resolve.
  "https://api64.ipify.org?format=json",
] as const;

export const IP_CHANNEL_ENDPOINTS: Record<IpLookupChannel, string> = {
  ip2location: "https://api.ip2location.io/",
  maxmind: "https://get.geojs.io/v1/ip/geo.json",
  "db-ip": "https://api.db-ip.com/v2/free/self",
  "ip-api": "http://ip-api.com/json/?fields=status,message,country,countryCode,regionName,city,isp,query",
};

export function resolveEgressEndpointsForChannel(
  channel?: IpLookupChannel,
  configured: string | undefined = process.env.ALIASMODE_EGRESS_ENDPOINTS,
): string[] {
  if (configured !== undefined) return resolveEgressEndpoints(configured);
  if (!channel) return [...DEFAULT_EGRESS_ENDPOINTS];
  const primary = IP_CHANNEL_ENDPOINTS[channel];
  const others = [
    ...Object.values(IP_CHANNEL_ENDPOINTS),
    ...DEFAULT_EGRESS_ENDPOINTS,
  ];
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const endpoint of [primary, ...others]) {
    if (!seen.has(endpoint)) {
      seen.add(endpoint);
      ordered.push(endpoint);
    }
  }
  return ordered;
}

export interface EgressInfo {
  ip: string;
  country?: string;
  region?: string;
  city?: string;
  org?: string;
}

export interface EgressLookupOptions {
  endpoints?: readonly string[];
  timeoutMs?: number;
  channel?: IpLookupChannel;
  onEndpointUsed?: (endpoint: string, fallbackUsed: boolean) => void;
}

/**
 * Resolve the lookup list. Operators whose proxy pools block the defaults may
 * set ALIASMODE_EGRESS_ENDPOINTS to a comma-separated list of HTTP(S) endpoints.
 */
export function resolveEgressEndpoints(
  configured: string | undefined = process.env.ALIASMODE_EGRESS_ENDPOINTS,
): string[] {
  const endpoints = configured === undefined
    ? [...DEFAULT_EGRESS_ENDPOINTS]
    : configured.split(",").map((value) => value.trim()).filter(Boolean);
  if (endpoints.length === 0) throw new Error("ALIASMODE_EGRESS_ENDPOINTS must contain at least one URL");
  for (const endpoint of endpoints) {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error(`invalid egress endpoint URL: ${endpoint}`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error(`egress endpoint must use http or https: ${endpoint}`);
    }
  }
  return endpoints;
}

/** Parse the JSON/plaintext shapes returned by common egress services. */
export function parseEgressResponse(body: string): EgressInfo | null {
  const raw = body.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") {
      if (parsed.status === "fail" || typeof parsed.error === "string" || (parsed.error && typeof parsed.error === "object")) {
        return null;
      }
      const candidate = [parsed.ip, parsed.query, parsed.ipAddress]
        .find((value) => typeof value === "string" && canonicalIp(value));
      if (typeof candidate === "string") {
        const info: EgressInfo = { ip: canonicalIp(candidate)! };
        const pick = (...keys: string[]) =>
          keys.map((k) => parsed[k]).find((v): v is string => typeof v === "string" && v.trim().length > 0);
        const country = pick("country", "countryCode", "country_code", "countryName", "country_name");
        const region = pick("region", "regionName", "region_name", "stateProv");
        const city = pick("city", "city_name");
        const org = pick("org", "isp", "as", "organization_name");
        if (country) info.country = country;
        if (region) info.region = region;
        if (city) info.city = city;
        if (org) info.org = org;
        return info;
      }
    }
  } catch {
    // Plain-text endpoint response.
  }
  const ip = canonicalIp(raw);
  return ip ? { ip } : null;
}

export type EgressLookupFailure =
  | "request_failed"
  | "service_failed"
  | "proxy_authentication_failed";

/** Fetch this machine's direct egress using the same endpoints/parser. */
export async function fetchDirectEgress(
  opts: EgressLookupOptions = {},
  fetchFn: typeof fetch = fetch,
  onFailure?: (failure: EgressLookupFailure) => void,
): Promise<EgressInfo | null> {
  const endpoints = opts.endpoints
    ? [...opts.endpoints]
    : resolveEgressEndpointsForChannel(opts.channel);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  for (let i = 0; i < endpoints.length; i++) {
    const endpoint = endpoints[i]!;
    try {
      const response = await fetchFn(endpoint, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        onFailure?.(response.status === 407 ? "proxy_authentication_failed" : "service_failed");
        continue;
      }
      const info = parseEgressResponse(await response.text());
      if (info) {
        opts.onEndpointUsed?.(endpoint, i > 0);
        return info;
      }
      onFailure?.("service_failed");
    } catch {
      onFailure?.("request_failed");
      // Try the next independent endpoint.
    }
  }
  return null;
}
