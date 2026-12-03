import { expect, test } from "bun:test";
import {
  fetchDirectEgress,
  parseEgressResponse,
  resolveEgressEndpoints,
  resolveEgressEndpointsForChannel,
} from "./egress.ts";

test("parseEgressResponse accepts JSON and plain IPv4/IPv6 responses", () => {
  expect(parseEgressResponse('{"ip":"203.0.113.4","country":"US"}')).toEqual({ ip: "203.0.113.4", country: "US" });
  expect(parseEgressResponse('{"query":"2001:db8::1"}')).toEqual({ ip: "2001:db8::1" });
  expect(parseEgressResponse("198.51.100.9\n")).toEqual({ ip: "198.51.100.9" });
});

test("parseEgressResponse rejects malformed responses", () => {
  expect(parseEgressResponse("")).toBeNull();
  expect(parseEgressResponse("not an ip")).toBeNull();
  expect(parseEgressResponse('{"ip":"localhost"}')).toBeNull();
});

test("egress endpoints support an operator override and reject invalid schemes", () => {
  expect(resolveEgressEndpoints("https://one.example/ip, http://127.0.0.1:8080/ip")).toEqual([
    "https://one.example/ip",
    "http://127.0.0.1:8080/ip",
  ]);
  expect(() => resolveEgressEndpoints("")).toThrow("at least one URL");
  expect(() => resolveEgressEndpoints("file:///tmp/ip")).toThrow("must use http or https");
});

test("direct egress reports request and service failures without exposing raw errors", async () => {
  const seen: string[] = [];
  const failures: string[] = [];
  const info = await fetchDirectEgress({
    endpoints: ["https://one.test/ip", "https://two.test/ip"],
  }, (async (endpoint: string) => {
    seen.push(endpoint);
    if (endpoint.includes("one")) throw new Error("unavailable");
    return new Response('{"ip":"198.51.100.7"}');
  }) as typeof fetch, (failure) => failures.push(failure));

  expect(info).toEqual({ ip: "198.51.100.7" });
  expect(seen).toEqual(["https://one.test/ip", "https://two.test/ip"]);
  expect(failures).toEqual(["request_failed"]);

  await expect(fetchDirectEgress({ endpoints: ["https://one.test/ip"] },
    (async () => new Response("rate limited", { status: 429 })) as unknown as typeof fetch,
    (failure) => failures.push(failure),
  )).resolves.toBeNull();
  expect(failures).toEqual(["request_failed", "service_failed"]);

  await expect(fetchDirectEgress({ endpoints: ["http://one.test/ip"] },
    (async () => new Response("proxy authentication required", { status: 407 })) as unknown as typeof fetch,
    (failure) => failures.push(failure),
  )).resolves.toBeNull();
  expect(failures).toEqual([
    "request_failed",
    "service_failed",
    "proxy_authentication_failed",
  ]);
});

test("parseEgressResponse handles IP2Location, DB-IP, and IP-API schemas and rejects failed IP-API status", () => {
  expect(parseEgressResponse(JSON.stringify({
    ip: "198.51.100.20",
    country_code: "US",
    region_name: "California",
    city_name: "Los Angeles",
    as: "AS15169 Google LLC",
  }))).toEqual({
    ip: "198.51.100.20",
    country: "US",
    region: "California",
    city: "Los Angeles",
    org: "AS15169 Google LLC",
  });

  expect(parseEgressResponse(JSON.stringify({
    ipAddress: "203.0.113.45",
    countryCode: "JP",
    stateProv: "Tokyo",
    city: "Minato",
  }))).toEqual({
    ip: "203.0.113.45",
    country: "JP",
    region: "Tokyo",
    city: "Minato",
  });

  expect(parseEgressResponse(JSON.stringify({
    status: "success",
    query: "192.0.2.88",
    countryCode: "DE",
    regionName: "Hesse",
    city: "Frankfurt",
    isp: "Example ISP",
  }))).toEqual({
    ip: "192.0.2.88",
    country: "DE",
    region: "Hesse",
    city: "Frankfurt",
    org: "Example ISP",
  });

  expect(parseEgressResponse(JSON.stringify({
    status: "fail",
    query: "192.0.2.88",
    message: "reserved range",
  }))).toBeNull();

  // Prefer ISO 2-letter countryCode over full country name (e.g. IP-API / MaxMind)
  expect(parseEgressResponse(JSON.stringify({
    status: "success",
    query: "203.0.113.77",
    country: "Japan",
    countryCode: "JP",
  }))).toEqual({
    ip: "203.0.113.77",
    country: "JP",
  });
});

test("resolveEgressEndpointsForChannel prioritizes selected channel and tracks fallback usage", async () => {
  const ipApiOrder = resolveEgressEndpointsForChannel("ip-api");
  expect(ipApiOrder[0]).toContain("ip-api.com");
  expect(ipApiOrder.length).toBeGreaterThan(2);

  const dbIpOrder = resolveEgressEndpointsForChannel("db-ip");
  expect(dbIpOrder[0]).toContain("db-ip.com");

  let usedEndpoint = "";
  const info = await fetchDirectEgress({
    channel: "ip-api",
    onEndpointUsed: (endpoint) => {
      usedEndpoint = endpoint;
    },
  }, (async (endpoint: string) => {
    if (endpoint.includes("ip-api.com")) {
      return new Response("rate limit", { status: 429 });
    }
    return new Response(JSON.stringify({ ipAddress: "203.0.113.9", countryCode: "SG" }));
  }) as typeof fetch);

  expect(info).toEqual({ ip: "203.0.113.9", country: "SG" });
  expect(usedEndpoint).not.toContain("ip-api.com");
});
