import { describe, expect, test } from "bun:test";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { startProxyRelay } from "./proxy-relay.ts";
import {
  TempEnvProxyPool,
  classifyProxyTraffic,
  defaultTempProxyPoolConfig,
} from "./temp-env-proxy-pool.ts";

describe("temp-env-proxy-pool", () => {
  test("classifyProxyTraffic enforces block -> forceProxy -> direct -> proxy priority", () => {
    const cfg = defaultTempProxyPoolConfig().split;
    expect(classifyProxyTraffic("www.google-analytics.com", "/g/collect", cfg)).toBe("block");
    expect(classifyProxyTraffic("accounts.google.com", "/logo.png", cfg)).toBe("proxy");
    expect(classifyProxyTraffic("pbs.twimg.com", "/media/123.jpg", { ...cfg, forceProxyDomains: ["twimg.com"] })).toBe("proxy");
    expect(classifyProxyTraffic("fonts.googleapis.com", "/css2", cfg)).toBe("direct");
    expect(classifyProxyTraffic("assets.neutral-cdn.example", "/static/bundle.woff2", cfg)).toBe("direct");
    expect(classifyProxyTraffic("api.some-app.example", "/v1/me", cfg)).toBe("proxy");

    // Disabled master switch forces everything through proxy
    expect(classifyProxyTraffic("www.google-analytics.com", "/g/collect", { ...cfg, enabled: false })).toBe("proxy");
    expect(classifyProxyTraffic("fonts.googleapis.com", "/css2", { ...cfg, enabled: false })).toBe("proxy");
  });

  test("live relay: blocks telemetry, tracks direct bytes, and falls back to upstream on direct fail", async () => {
    const events: Array<{ kind: string; host: string; bytes?: number }> = [];
    let upstreamHits = 0;

    // Mock upstream HTTP proxy server that answers plain HTTP requests with 200 OK
    const upstream = net.createServer((sock) => {
      sock.once("data", () => {
        upstreamHits++;
        const body = "via-upstream-ok";
        sock.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;

    // Mock direct target HTTP server
    const directServer = net.createServer((sock) => {
      sock.once("data", () => {
        const body = "direct-static-bytes-0123456789";
        sock.end(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((r) => directServer.listen(0, "127.0.0.1", r));
    const directPort = (directServer.address() as net.AddressInfo).port;

    const relay = await startProxyRelay(
      { type: "http", host: "127.0.0.1", port: upstreamPort, user: "", pass: "" },
      {
        shouldBlock: (host) => host === "blocked.example",
        shouldDirect: (host) => host === "127.0.0.1" || host === "direct-fail.invalid",
        fallbackToUpstreamOnDirectFail: true,
        onTraffic: (ev) => events.push(ev),
        handshakeTimeoutMs: 1500,
      },
    );

    try {
      // 1. Blocked telemetry request -> 204
      const blockedRes = await fetch(`http://127.0.0.1:${relay.port}/collect`, {
        proxy: `http://127.0.0.1:${relay.port}`,
        headers: { Host: "blocked.example" },
      } as any);
      expect(blockedRes.status).toBe(204);

      // 2. Direct static asset -> served directly without hitting upstream
      const directRes = await fetch(`http://127.0.0.1:${directPort}/app.woff2`, {
        proxy: `http://127.0.0.1:${relay.port}`,
      } as any);
      expect(await directRes.text()).toBe("direct-static-bytes-0123456789");
      expect(upstreamHits).toBe(0);

      // 3. Direct failure falls back to upstream proxy
      const fbRes = await fetch(`http://direct-fail.invalid/style.css`, {
        proxy: `http://127.0.0.1:${relay.port}`,
      } as any);
      expect(await fbRes.text()).toBe("via-upstream-ok");
      expect(upstreamHits).toBe(1);

      await new Promise((r) => setTimeout(r, 80));
      expect(events.some((e) => e.kind === "blocked" && e.host === "blocked.example")).toBe(true);
      expect(events.some((e) => e.kind === "direct" && (e.bytes ?? 0) > 0)).toBe(true);
      expect(events.some((e) => e.kind === "fallback" && e.host === "direct-fail.invalid")).toBe(true);
      expect(events.some((e) => e.kind === "proxied")).toBe(true);
    } finally {
      relay.close();
      upstream.close();
      directServer.close();
    }
  });

  test("pool CRUD, strategies, password omission in views, and debounced stats flush", () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tpp-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const pool = new TempEnvProxyPool(store);
    try {
      const e1 = pool.addEntry({ raw: "http://alice:supersecret@10.0.0.1:8080", label: "Node A" });
      const e2 = pool.addEntry({ raw: "socks5://10.0.0.2:1080:bob:pass2", label: "Node B" });
      expect((e1 as any).pass).toBeUndefined();
      expect(e1.hasAuth).toBe(true);
      expect(e2.type).toBe("socks5");

      // Round-robin alternates
      pool.updateConfig({ strategy: "round_robin" });
      const p1 = pool.pickProxy()!;
      const p2 = pool.pickProxy()!;
      expect(p1.entry.id).not.toBe(p2.entry.id);

      pool.recordTraffic({ kind: "direct", host: "cdn.jsdelivr.net", bytes: 4096 });
      pool.recordTraffic({ kind: "blocked", host: "google-analytics.com" });
      pool.dispose();

      // Re-open and confirm stats persisted
      const pool2 = new TempEnvProxyPool(store);
      expect(pool2.getStats().directBytes).toBe(4096);
      expect(pool2.getStats().blockedRequests).toBe(1);
      expect(pool2.removeEntry(e1.id)).toBe(true);
      expect(pool2.listEntries().length).toBe(1);
      pool2.dispose();
    } finally {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });
});
